"""Extractive analysis. All quotes are slices of the original page text."""
import re
from collections import Counter, defaultdict
import numpy as np

MONTH = r"(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)"
FIELDS = {
    "Invoice number": r"(?i:\binvoice\s*(?:(?:number|no\.?|id)\s*[:#-]?|[:#])\s*)((?=[\w/-]*\d)[A-Za-z0-9][A-Za-z0-9_/-]*)",
    "Date": rf"(?i)\b(?:\d{{4}}-\d{{2}}-\d{{2}}|\d{{1,2}}[./-]\d{{1,2}}[./-]\d{{2,4}}|{MONTH}\s+\d{{1,2}}(?:st|nd|rd|th)?,?\s+\d{{4}}|\d{{1,2}}\s+{MONTH}\s+\d{{4}})\b",
    "Amount": r"(?i)(?:[$€£₹]|\b(?:USD|INR|EUR|GBP|Rs\.?))\s*[\d,]+(?:\.\d+)?|\b[\d,]+(?:\.\d+)?\s*(?:USD|INR|EUR|GBP)\b",
    "Organization": r"(?:(?i:organization|company|vendor|supplier|employer)\s*:\s*([^\n;|,]{2,80})|\b(?:[A-Z][\w&-]* ){1,5}(?:Inc|Corp|Corporation|LLC|Ltd|Limited|Technologies|University|Bank|Foundation)\b)",
    "Name": r"(?i:name|employee|contact|customer|author|owner|signed by|prepared by|bill to|mr\.|ms\.|mrs\.|dr\.)\s*:?\s+([A-Z][\w'-]+(?: [A-Z][\w'-]+){1,3})",
}
ACTION = re.compile(r"\b(must|shall|needs? to|required to|responsible for|action item|to.do)\b|^(?:please )?(?:send|submit|pay|review|confirm|complete|deliver|schedule|approve|renew|notify)\b", re.I)
STOP = set("about after their under there which would should shall could invoice number before these those within from have with that this will must they where when than each date name days into been your".split())


def heading(line):
    return len(line) <= 100 and bool(re.match(
        r"^(?:#{1,6} |(?i:chapter|section|part)\s+[\dIVX]+|\d+(?:\.\d+)*[.)]?\s+[A-Z])", line
    ) or re.fullmatch(r"[A-Z][A-Z &-]{2,65}", line)
        or (line.istitle() and len(line.split()) <= 6 and not re.search(r"[:\d.!?]", line)))


def finding(label, value, *units):
    return {"label": label, "value": value,
            "sources": [{"index": u[0], "quote": u[1]} for u in units]}


def units(pages):
    result = []
    section = None
    for index, page in pages:
        for line in page["text"].splitlines():
            line = line.strip()
            if not line:
                continue
            if heading(line):
                section = line
            for sentence in re.split(r"(?<=[.!?])\s+(?=[A-Z])", line):
                for start in range(0, len(sentence), 720):
                    text = sentence[start:start+720].strip()
                    if text:
                        result.append((index, text, section or "Page "+str(page["page"])))
                        if len(result) > 25000:
                            raise ValueError("Too many passages")
    return result


def extract(items, entities_only=False):
    seen = set()
    rows = []
    words = Counter()
    first = {}
    for u in items:
        line = u[1]
        for field, pattern in FIELDS.items():
            for match in re.finditer(pattern, line):
                value = (match.group(1) if match.lastindex else match.group()).strip().rstrip(".")
                key = (field, value.casefold())
                if key not in seen:
                    rows.append(finding(field, value, u))
                    seen.add(key)
        if not entities_only:
            if heading(line):
                rows.append(finding("Heading", line, u))
            cells = [v.strip() for v in line.strip("|").split("|")]
            if len(cells) >= 2 and all(cells):
                rows.append(finding("Table row", line, u))
            for word in re.findall(r"\b[a-zA-Z]{4,}\b", line.lower()):
                if word not in STOP:
                    words[word] += 1
                    first.setdefault(word, u)
        if len(rows) > 2000:
            raise ValueError("Too many extracted fields")
    for word, _ in words.most_common(10):
        rows.append(finding("Keyword", word, first[word]))
    return rows


def sample(items, limit):
    if len(items) <= limit:
        return items
    return [items[i] for i in np.linspace(0, len(items)-1, limit, dtype=int)]


def rank(items, count, encode):
    # Centroid relevance with a redundancy penalty for near duplicate sentences.
    items = list({u[1]:u for u in reversed(items)}.values())[::-1]
    if len(items) <= count:
        return items
    vectors = np.asarray(encode([u[1] for u in items]))
    relevance = vectors @ vectors.mean(axis=0)
    picked = []
    novelty = np.zeros(len(items))
    for _ in range(count):
        scores = relevance - .42 * novelty
        scores[picked] = -np.inf
        best = int(scores.argmax())
        if novelty[best] > .97:
            break
        picked.append(best)
        novelty = np.maximum(novelty, vectors @ vectors[best])
    return [items[i] for i in sorted(picked)]


def summarize(items, mode, encode):
    if mode == "entities":
        return extract(items, True)
    if mode == "actions":
        return [finding("Action item", u[1], u) for u in items if ACTION.search(u[1])]
    groups = defaultdict(list)
    for u in items:
        groups[u[2] if mode == "chapters" else mode.title()].append(u)
    rows = []
    for label, group in groups.items():
        body = [u for u in group if u[1] != label] or group
        for u in rank(body, {"executive":3, "detailed":12, "takeaways":5, "chapters":2}[mode], encode):
            rows.append(finding(label, u[1], u))
    return rows


def classify(left, right):
    a, b = left.casefold(), right.casefold()
    if a == b:
        return "Identical"
    neg = r"\b(?:no|not|never|cannot|prohibited|forbidden|disallowed|without)\b"
    if bool(re.search(neg, a)) != bool(re.search(neg, b)):
        return "Possible contradiction"
    if re.findall(r"\d+(?:\.\d+)?", a) != re.findall(r"\d+(?:\.\d+)?", b):
        return "Changed values"
    return "Similar wording" if set(a.split()) == set(b.split()) else "Related passages"


def compare(groups, encode):
    vectors = [np.asarray(encode([u[1] for u in group])) for group in groups]
    result = []
    baseline = groups[0]
    for n, other in enumerate(groups[1:], 1):
        scores = vectors[0] @ vectors[n].T
        matched_left, matched_right = set(), set()
        # Greedy one-to-one matching prevents a clause from hiding multiple omissions.
        for i, j in sorted(zip(*np.where(scores >= .58)), key=lambda pair: -scores[pair]):
            if i in matched_left or j in matched_right:
                continue
            left, right = baseline[i], other[j]
            if heading(left[1]) != heading(right[1]):
                continue
            matched_left.add(i)
            matched_right.add(j)
            label = classify(left[1], right[1])
            detail = f"Source 1 and source {n+1}"
            if label == "Changed values":
                values = [", ".join(re.findall(r"\d[\d,]*(?:\.\d+)?", u[1])) or "No number" for u in (left, right)]
                detail = " → ".join(values)[:720]
            result.append(finding(label, detail, left, right))
        for i, u in enumerate(baseline):
            if i not in matched_left:
                result.append(finding("Unmatched heading" if heading(u[1]) else "No matching passage", f"No paired match in source {n+1}", u))
        for j, u in enumerate(other):
            if j not in matched_right:
                result.append(finding("Unmatched heading" if heading(u[1]) else "No matching passage", "No paired match in source 1", u))
    return sorted(result, key=lambda r:r["label"] in ("Identical","Similar wording"))


def analyze(body, encode):
    mode = body["mode"]
    groups = defaultdict(list)
    for i, page in enumerate(body["pages"]):
        groups[page["version"]].append((i, page))
    passages = [units(group) for group in groups.values()]
    if not all(passages):
        raise ValueError("Empty document")
    sampled = mode in ("compare","executive","detailed","takeaways","chapters") and any(len(g)>240 for g in passages)
    if sampled:
        passages = [sample(g,240) for g in passages]
    if mode == "compare":
        rows = compare(passages, encode)
    else:
        rows = []
        for group in passages:
            rows.extend(extract(group) if mode == "extract" else summarize(group,mode,encode))
    if len(rows)>2000:
        raise ValueError("Too many findings")
    return {"rows":rows,"sampled":sampled}

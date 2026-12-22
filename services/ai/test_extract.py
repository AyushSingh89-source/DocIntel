from pathlib import Path
import pytest
from main import extract

@pytest.mark.parametrize("name,mime,answer", [
    ("notice.pdf","application/pdf","60 days"),
    ("notice.png","image/png","45 days"),
    ("notice.jpg","image/jpeg","15 days"),
    ("notice.jpeg","image/jpeg","30 days"),
    ("contract.docx","application/vnd.openxmlformats-officedocument.wordprocessingml.document","April 17"),
])
def test_fixture(name, mime, answer):
    page = extract((Path("/fixtures") / name).read_bytes(), mime)[0]
    assert answer in page["text"]
    assert page["number"] == 1

def test_bad_pdf():
    with pytest.raises(Exception):
        extract(b"broken", "application/pdf")

def test_text():
    assert extract(b"\x00Hello", "text/plain")[0]["text"] == "Hello"

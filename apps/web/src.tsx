import { lazy, Suspense } from "react";
const Chat = lazy(() => import("./chat"));
const Analysis = lazy(() => import("./analysis"));
const Analytics = lazy(() => import("./analytics"));
import { Library } from "./library";
import { useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import {
  BrowserRouter,
  Link,
  useLocation,
  useNavigate,
} from "react-router-dom";
import {
  Layers,
  ArrowRight,
  Moon,
  Sun,
  ChartColumn,
  MessagesSquare,
  Files,
  LogOut,
  ShieldCheck,
} from "lucide-react";
import "./style.css";
import "./desk.css";
const titles: Record<string, string> = {
  login: "Sign in",
  register: "Create account",
  "verify-email": "Verify your email",
  "forgot-password": "Request reset code",
  "reset-password": "Reset password",
  "resend-verification": "Request verification code",
};
async function post(route: string, body = {}, access = "") {
  const response = await fetch("/api/v1/auth/" + route, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + access,
    },
    body: JSON.stringify(body),
  });
  if (!response.ok)
    throw Error(
      response.status === 429
        ? "Too many requests. Try again in a minute."
        : response.status === 401
          ? "Check your password and verify your email."
          : "Check your details or request a new code.",
    );
  return response;
}
function App() {
  const navigate = useNavigate();
  const page = useLocation().pathname.slice(1) || "login";
  const [dark, setDark] = useState(localStorage.theme === "dark");
  const [error, fail] = useState("");
  const [busy, setBusy] = useState(false);
  const [access, setAccess] = useState("");
  const [spaces, setSpaces] = useState<
    { id: string; name: string; role: string }[]
  >([]);
  async function enter(response: Response) {
    const { accessToken } = await response.json();
    const data = await fetch("/api/v1/workspaces", {
      headers: { Authorization: "Bearer " + accessToken },
    });
    if (!data.ok) throw Error("Workspace unavailable");
    setSpaces(await data.json());
    setAccess(accessToken);
    if (!["chat", "analysis", "analytics"].includes(page))
      navigate("/dashboard", { replace: true });
  }
  useEffect(() => {
    if (
      ["dashboard", "chat", "analysis", "analytics"].includes(page) &&
      !access
    )
      post("refresh")
        .then(enter)
        .catch(() => navigate("/login", { replace: true }));
  }, [page, access]);
  useEffect(() => fail(""), [page]);
  if (page === "analytics")
    return (
      <Suspense fallback="Opening analytics…">
        {access && (
          <Analytics
            access={access}
            dark={dark}
            toggle={() => {
              localStorage.theme = dark ? "light" : "dark";
              setDark(!dark);
            }}
          />
        )}
      </Suspense>
    );
  if (page === "analysis")
    return (
      <Suspense fallback="Opening analysis…">
        {access && (
          <Analysis
            access={access}
            dark={dark}
            toggle={() => {
              localStorage.theme = dark ? "light" : "dark";
              setDark(!dark);
            }}
          />
        )}
      </Suspense>
    );
  if (page === "chat")
    return (
      <Suspense fallback="Opening chat…">
        {access && (
          <Chat
            access={access}
            dark={dark}
            toggle={() => {
              localStorage.theme = dark ? "light" : "dark";
              setDark(!dark);
            }}
          />
        )}
      </Suspense>
    );
  if (page === "dashboard")
    return (
      <main className={"desk " + (dark ? "night" : "")}>
        <header>
          <div>
            <strong>
              <Layers />
              DocIntel
            </strong>
            <span>
              <ShieldCheck size={17} />
              Local processing
            </span>
            <button
              aria-label="Toggle theme"
              onClick={() => {
                localStorage.theme = dark ? "light" : "dark";
                setDark(!dark);
              }}
            >
              {dark ? <Sun /> : <Moon />}
            </button>
            <button
              onClick={async () => {
                try {
                  await post("logout", {}, access);
                  setAccess("");
                  setSpaces([]);
                  navigate("/login");
                } catch {
                  fail("Could not sign out. Please retry.");
                }
              }}
            >
              <LogOut size={17} />
              Sign out
            </button>
          </div>
        </header>
        <div className="desk-body">
          {error && <p role="alert">{error}</p>}
          {!access ? (
            <p>Opening your library…</p>
          ) : !spaces.length ? (
            <p>No workspace memberships found.</p>
          ) : (
            spaces.map((s) => (
              <section key={s.id}>
                <div className="desk-title">
                  <h1>{s.name}</h1>
                  <small>{s.role}</small>
                </div>
                <nav aria-label={s.name}>
                  <Link to={"/chat?workspace=" + s.id}>
                    <MessagesSquare />
                    <span>
                      Open AI workspace
                      <small>Ask questions and check citations</small>
                    </span>
                    <ArrowRight />
                  </Link>
                  <Link to={"/analysis?workspace=" + s.id}>
                    <Files />
                    <span>
                      Analyze documents
                      <small>Summarize, compare and extract</small>
                    </span>
                    <ArrowRight />
                  </Link>
                  <Link to={"/analytics?workspace=" + s.id}>
                    <ChartColumn />
                    <span>
                      View analytics
                      <small>Review activity and performance</small>
                    </span>
                    <ArrowRight />
                  </Link>
                </nav>
                <Library workspace={s.id} access={access} />
              </section>
            ))
          )}
        </div>
      </main>
    );
  const code = ["verify-email", "reset-password"].includes(page);
  const fields = [
    ...(page === "register" ? ["name"] : []),
    code ? "token" : "email",
    ...(["register", "login", "reset-password"].includes(page)
      ? ["password"]
      : []),
  ];
  const next: Record<string, string> = {
    register: "verify-email",
    "resend-verification": "verify-email",
    "forgot-password": "reset-password",
  };
  return (
    <main
      className={
        "grid min-h-dvh lg:grid-cols-2 " +
        (dark ? "bg-slate-950 text-white" : "bg-white text-slate-950")
      }
    >
      {
        <aside className="art hidden lg:flex flex-col justify-between text-white p-16">
          <strong className="flex items-center gap-3 text-2xl">
            <Layers />
            DocIntel
          </strong>
          <div
            aria-hidden
            className="relative aspect-square w-full max-w-lg mx-auto"
          >
            <div className="sheet" />
            <div className="sheet" />
            <div className="sheet">
              <i />
              <i />
              <i />
              <i />
              <i />
            </div>
          </div>
          <h2 className="text-4xl font-semibold tracking-tight">
            Ask your documents.
            <br />
            Check every source.
          </h2>
        </aside>
      }
      <section className="relative grid place-items-center p-8 py-20">
        <button
          className="absolute top-6 right-6"
          aria-label="Toggle theme"
          onClick={() => {
            localStorage.theme = dark ? "light" : "dark";
            setDark(!dark);
          }}
        >
          {dark ? <Sun /> : <Moon />}
        </button>
        <div className={"w-full min-w-0 space-y-6 " + "max-w-sm"}>
          <strong className="flex gap-2 lg:hidden">
            <Layers />
            DocIntel
          </strong>
          {titles[page] ? (
            <>
              <h1 className="text-3xl font-semibold tracking-tight">
                {titles[page]}
              </h1>
              {code && (
                <p>Paste the code from your email. It expires in 30 minutes.</p>
              )}
              <form
                key={page}
                className="space-y-5"
                onSubmit={async (e) => {
                  e.preventDefault();
                  setBusy(true);
                  fail("");
                  try {
                    const res = await post(
                      page,
                      Object.fromEntries(new FormData(e.currentTarget)),
                    );
                    if (page === "login") await enter(res);
                    else navigate("/" + (next[page] || "login"));
                  } catch (err) {
                    fail((err as Error).message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {fields.map((f) => (
                  <label key={f} className="block text-sm font-medium">
                    {f === "token"
                      ? "Email code"
                      : f === "name"
                        ? "Full name"
                        : f === "email"
                          ? "Email address"
                          : "Password · 12 characters minimum"}
                    <input
                      autoComplete={
                        f === "token"
                          ? "one-time-code"
                          : f === "password"
                            ? page === "login"
                              ? "current-password"
                              : "new-password"
                            : f
                      }
                      name={f}
                      required
                      type={f === "email" || f === "password" ? f : "text"}
                      minLength={f === "password" ? 12 : 1}
                      maxLength={
                        f === "password" ? 128 : f === "name" ? 80 : 254
                      }
                    />
                  </label>
                ))}
                <button
                  disabled={busy}
                  className="flex w-full justify-center gap-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white p-3 font-semibold"
                >
                  {busy ? "Please wait…" : titles[page]}
                  <ArrowRight />
                </button>
              </form>
              <nav className="flex flex-wrap justify-between gap-4 text-sm">
                {page === "login" ? (
                  <>
                    <Link to="/forgot-password">Forgot password?</Link>
                    <Link to="/register">Create account</Link>
                    <Link to="/resend-verification">Resend verification</Link>
                  </>
                ) : (
                  <Link to="/login">Back to sign in</Link>
                )}
              </nav>
            </>
          ) : (
            <Link to="/login">Sign in</Link>
          )}
          {error && (
            <p role="alert" className="text-red-500">
              {error}
            </p>
          )}
        </div>
      </section>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(
  <BrowserRouter>
    <App />
  </BrowserRouter>,
);

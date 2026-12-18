import { render } from "preact";
import { CloudmailError } from "./api.ts";
import { App } from "./app.tsx";
import { registerWebMcp } from "./webmcp.ts";
import "./style.css";

// call() has already shown an operation's error as a toast; don't report it twice.
addEventListener("unhandledrejection", (e) => { if (e.reason instanceof CloudmailError) e.preventDefault(); });

render(<App />, document.getElementById("app")!);
registerWebMcp();

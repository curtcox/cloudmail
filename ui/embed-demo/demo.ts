// A stand-in host page for `pnpm --filter @cloudmail/ui dev`: mounts the embeddable UI with a
// transport that counts requests and marks them, the way a gateway's would add its authorization.
// Here it uses this origin's local-mode session (sign in at http://localhost:8787 first); a real
// host sends `/mail-api${path}` to its gateway, which calls cloudmail's Front.request.
import { mount } from "../src/embed.tsx";

let n = 0;
const count = document.getElementById("count")!;
mount(document.getElementById("mail")!, {
  basePath: "/embed-demo",
  transport: (path, init) => {
    if (!path.startsWith("/v1/")) throw new Error(`the embedded UI asked for ${path}`);
    count.textContent = String(++n);
    const headers = new Headers(init?.headers);
    headers.set("x-demo-transport", "1");
    return fetch(path, { ...init, headers, credentials: "same-origin" });
  },
});

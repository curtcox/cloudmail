// Stands in for devicebasedauth.org's own page, where a person approves a sign-in on their device.
import { useEffect, useRef, useState } from "preact/hooks";
import type { Person } from "../contract.ts";
import { instance, signingIn, signIns } from "./state.ts";

export function usePeople(): Person[] {
  const [people, setPeople] = useState<Person[]>([]);
  useEffect(() => { void instance.value?.people().then(setPeople); }, [instance.value, signIns.value]);
  return people;
}

/** An invite link's code; the link itself points at the address a real instance would have. */
const inviteCode = (link: string) => link.trim().split("/").pop() ?? "";

export function SignInDialog({ onSignedIn }: { onSignedIn: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const people = usePeople();
  const [invite, setInvite] = useState("");
  const [error, setError] = useState("");
  useEffect(() => { dialog.current?.showModal(); }, []);
  const approve = async (account: string, code?: string) => {
    try {
      await instance.value!.signIn(account, code);
      signingIn.value = false;
      onSignedIn();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <dialog class="demo-dialog" ref={dialog} aria-labelledby="signin-title" onClose={() => { signingIn.value = false; }}>
      <p class="demo-tag">Simulated</p>
      <h2 id="signin-title">devicebasedauth.org</h2>
      <p>On a real instance, your phone or computer would ask you to approve signing in to mail.example.com. Here, choose whose device this is:</p>
      <div class="demo-people">
        {people.map((p) => <button class="btn" key={p.account} onClick={() => void approve(p.account)}><b>{p.name}</b> <span class="muted">{p.role}</span></button>)}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); void approve(`acct_guest_${inviteCode(invite).slice(0, 8) || "new"}`, inviteCode(invite) || undefined); }}>
        <label>Someone new, with an invite link
          <input value={invite} onInput={(e) => setInvite(e.currentTarget.value)} placeholder="https://mail.example.com/auth/invite/…" /></label>
        <button class="btn">Approve as someone new</button>
      </form>
      <p class="muted small">An admin makes invite links under Admin, People. Without one, a stranger is turned away.</p>
      {error && <p class="demo-refused" role="alert">{error}</p>}
      <button class="link" onClick={() => dialog.current?.close()}>Cancel</button>
    </dialog>
  );
}

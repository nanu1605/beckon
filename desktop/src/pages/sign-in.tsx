import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { SHORT_NAME } from "../../../shared/generated/typescript/identity.ts";
import { cancelSignIn, moveHere, reopenBrowser, sendCode, signInWays, type SignInStep, signInWithCode, signInWithGoogle } from "../bridge.ts";
import { GoogleIcon, MailIcon } from "../icons.tsx";
import { OrbView } from "../orb/orb.tsx";
import { Note, useRequest } from "../parts.tsx";

/** Counts the seconds down until a new code can be sent. */
const useCountdown = (): [number, (seconds: number) => void] => {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (left <= 0) return undefined;
    const timer = setTimeout(() => setLeft(left - 1), 1_000);
    return () => clearTimeout(timer);
  }, [left]);
  return [left, setLeft];
};

type Step = { at: "start" } | { at: "browser" } | { at: "address" } | { at: "code"; email: string } | { at: "move"; other: string; left: number };

/** Signing in (13.5, step 1). When it is done, the program says so in the state, and this page goes away by itself. */
export const SignIn = ({ signedOut }: { signedOut: string | null }) => {
  const [step, setStep] = useState<Step>({ at: "start" });
  const [ways, setWays] = useState<{ google: boolean; email: boolean }>();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [wait, setWait] = useCountdown();
  const { busy, problem, run, clear } = useRequest();
  const field = useRef<HTMLInputElement>(null);

  const load = () => run(async () => setWays(await signInWays()));
  useEffect(() => void load(), []);
  useLayoutEffect(() => field.current?.focus(), [step.at]);

  const follow = (result: SignInStep): void => {
    if (result.step === "device_taken") setStep({ at: "move", other: result.other_device, left: result.moves_left });
  };
  const back = (): void => { clear(); setCode(""); setStep({ at: "start" }); };
  const google = () => run(async () => {
    setStep({ at: "browser" });
    try { follow(await signInWithGoogle()); } catch (error) { setStep({ at: "start" }); throw error; }
  });
  const askForCode = (address: string) => run(async () => {
    setWait(await sendCode(address));
    setCode("");
    setStep({ at: "code", email: address });
  });

  const page = (title: string, lead: string, content: ComponentChildren) => (
    <main class="welcome">
      <OrbView character="sterling" size={180} mode={busy && step.at !== "browser" ? "working" : "idle"} />
      <h1>{title}</h1>
      <p class="lead">{lead}</p>
      <div class="stack">{content}{problem && <Note>{problem}</Note>}</div>
    </main>
  );

  switch (step.at) {
    case "start":
      return page(`Welcome to ${SHORT_NAME}`, "Sign in to start your free trial.", ways ? (
        <>
          {ways.google && <button type="button" class="button google" disabled={busy} onClick={google}><GoogleIcon />Continue with Google</button>}
          {ways.email && <button type="button" class="button" disabled={busy} onClick={() => { clear(); setStep({ at: "address" }); }}><MailIcon />Continue with email</button>}
          {!ways.google && !ways.email && <Note>Signing in is not set up on the server yet.</Note>}
          <p class="muted small">By continuing, you confirm that you are 18 or older.</p>
          {signedOut && !problem && <Note>{signedOut}</Note>}
        </>
      ) : problem ? <button type="button" class="button main" onClick={load}>Try again</button> : null);

    case "browser":
      return page("Go on in your browser", `Choose your Google account there, then come back to ${SHORT_NAME}.`, (
        <>
          <button type="button" class="button" onClick={() => void reopenBrowser()}>Open the page again</button>
          <button type="button" class="link" onClick={() => void cancelSignIn()}>Cancel</button>
        </>
      ));

    case "address":
      return page("What is your email address?", "We send you a code with six digits. You need no password.", (
        <form class="stack" style={{ marginTop: 0 }} onSubmit={(event) => { event.preventDefault(); void askForCode(email.trim()); }}>
          <input ref={field} class="field" type="email" required maxLength={254} aria-label="Email address" placeholder="you@example.com" value={email} onInput={(event) => setEmail(event.currentTarget.value)} />
          <button type="submit" class="button main" disabled={busy || !email.trim()}>Send the code</button>
          <button type="button" class="link" onClick={back}>Back</button>
        </form>
      ));

    case "code":
      return page("Type the code", `It is in the email that we have just sent to ${step.email}.`, (
        <form class="stack" style={{ marginTop: 0 }} onSubmit={(event) => { event.preventDefault(); void run(async () => follow(await signInWithCode(code))); }}>
          <input
            ref={field} class="field" inputMode="numeric" required maxLength={64} pattern="[0-9]{6}" autocomplete="off" aria-label="Code with six digits" placeholder="123456" value={code}
            onInput={(event) => { const digits = event.currentTarget.value.replace(/\D/g, "").slice(0, 6); event.currentTarget.value = digits; setCode(digits); }}
          />
          <button type="submit" class="button main" disabled={busy || code.length !== 6}>Sign in</button>
          {wait > 0 ? <p class="muted small waiting">You can ask for a new code in {wait} seconds.</p> : <button type="button" class="link" disabled={busy} onClick={() => void askForCode(step.email)}>Send a new code</button>}
          <button type="button" class="link" onClick={back}>Use another way</button>
        </form>
      ));

    case "move":
      return page(`Move ${SHORT_NAME} to this PC?`, `Your account is in use on ${step.other}. It would be signed out there.`, (
        <>
          <button type="button" class="button main" disabled={busy || step.left === 0} onClick={() => void run(async () => follow(await moveHere()))}>Move it to this PC</button>
          <button type="button" class="button" onClick={back}>Cancel</button>
          <p class="muted small">{step.left === 0 ? "You have moved it too often. It works again when the first of these moves is 30 days old." : `You can still do this ${step.left === 1 ? "once" : `${step.left} times`} in the next 30 days.`}</p>
        </>
      ));
  }
};

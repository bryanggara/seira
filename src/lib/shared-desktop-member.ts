import { useEffect, useState } from "react";

import { isSharedDesktopMember, readSessionState } from "./session";

let known: boolean | null = null;
let reading: Promise<boolean> | null = null;

function lookUp(): Promise<boolean> {
  reading ??= readSessionState().then(
    (state) => (known = state.kind === "unreachable" ? false : isSharedDesktopMember(state)),
    () => {
      reading = null;
      return false;
    },
  );
  return reading;
}

/** Whether this person is a member of a desktop app its owner shares: the Board and todos are the owner's, so they are
 * not shown. False until the server answers. */
export function useSharedDesktopMember(): boolean {
  const [member, setMember] = useState(known ?? false);
  useEffect(() => {
    let alive = true;
    void lookUp().then((answer) => {
      if (alive) setMember(answer);
    });
    return () => {
      alive = false;
    };
  }, []);
  return member;
}

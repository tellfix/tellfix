import { createContext, useContext, useState } from "react";

/** Reset just the contact fields when the reporter changes. Remounting the
 *  whole form would discard its message, voice note or picked element. */
export const ReporterScope = createContext("");

export function useReporterContact(defaultEmail: string, defaultName: string) {
  const scope = useContext(ReporterScope);
  const [owner, setOwner] = useState(scope);
  const [email, setEmail] = useState(defaultEmail);
  const [name, setName] = useState(defaultName);
  if (scope !== owner) {
    setOwner(scope);
    setEmail(defaultEmail);
    setName(defaultName);
  }
  return { email, setEmail, name, setName };
}

import { useTellfix } from "@tellfix/web/react";

export function App() {
  const { open } = useTellfix();
  return (
    <main>
      <h1>React</h1>
      <button onClick={open}>Report a bug</button>
    </main>
  );
}

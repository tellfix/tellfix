import { useTellfix } from "@tellfix/web/react";

export default function Home() {
  const { open } = useTellfix();
  return (
    <main>
      <h1>React Router</h1>
      <button onClick={open}>Report a bug</button>
    </main>
  );
}

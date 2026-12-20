import { Link } from "react-router";

const WORDMARK_CLASS = "flex w-fit shrink-0 items-center gap-2";

export function Wordmark({ link = true }: { link?: boolean }) {
  const content = (
    <>
      <img src="/assets/tellfix-logo.png" alt="" className="h-5 w-5 object-contain" width={20} height={20} />
      <span className="text-sm font-bold tracking-tight text-emphasis">tellfix</span>
    </>
  );
  if (!link) return <span className={WORDMARK_CLASS}>{content}</span>;
  return (
    <Link to="/" className={WORDMARK_CLASS}>
      {content}
    </Link>
  );
}

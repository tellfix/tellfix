import { Webhook } from "lucide-react";
import type { IntegrationProvider } from "@tellfix/shared";

import { GithubMark } from "./GithubMark";

export function AzureDevopsMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 18 18" fill="currentColor" className={className} aria-hidden>
      <path d="M17 4v9.74l-4 3.28-6.2-2.26V17l-3.51-4.59 10.23.8V4.44zm-3.41.49L7.85 1v2.29L2.58 4.84 1 6.87v4.61l2.26 1V6.57z" />
    </svg>
  );
}

/** Slack's mark in one colour, like the others here: the dashboard keeps to
 *  neutral and red (design-rules.test.ts). */
export function SlackMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52zm1.271 0a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313zM8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zm0 1.271a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312zM18.956 8.834a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834zm-1.268 0a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312zM15.165 18.956a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52zm0-1.268a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313z" />
    </svg>
  );
}

/** A plain mark for Jira, in one colour like the others: a tile with a
 *  hooked stroke. Not Atlassian's artwork. */
export function JiraMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" className={className} aria-hidden>
      <rect x="2.5" y="2.5" width="19" height="19" rx="5" strokeWidth="2" />
      <path d="M14.5 7v6.5a3 3 0 0 1-6 0" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Linear's mark in one colour, like the others here. */
export function LinearMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 100 100" fill="currentColor" className={className} aria-hidden>
      <path d="M1.2 61.5c-.2-1 1-1.6 1.7-.9l36.5 36.5c.7.7.1 1.9-.9 1.7A50.2 50.2 0 0 1 1.2 61.5ZM0 46.9c0 .3.1.6.3.8l52 52c.2.2.5.3.8.3 2.3-.1 4.6-.4 6.8-.9.8-.2 1-1.1.5-1.7L2.6 39.6c-.6-.6-1.5-.3-1.7.5-.4 2.2-.7 4.5-.9 6.8Zm4.2-17.2c-.2.4-.1.8.2 1.1l64.8 64.8c.3.3.7.4 1.1.2 1.8-.8 3.5-1.7 5.1-2.7.5-.3.6-1.1.2-1.5L8.4 24.4c-.4-.4-1.2-.4-1.5.2-1 1.6-1.9 3.3-2.7 5.1Zm8.5-11.6c-.4-.3-.4-.9 0-1.3A50 50 0 1 1 83.2 87.3c-.4.4-.9.4-1.3 0L12.7 18.1Z" />
    </svg>
  );
}

/** Microsoft Teams' mark, drawn plainly in one colour: a tile with a T, and
 *  the two people behind it. */
export function TeamsMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <circle cx="19.5" cy="5.5" r="2.25" />
      <path d="M17 9h5a1 1 0 0 1 1 1v4.5a3 3 0 0 1-3 3h-.5a2.5 2.5 0 0 1-2.5-2.5z" />
      <circle cx="13" cy="4" r="3" />
      <path
        fillRule="evenodd"
        d="M2.5 7h11a1.5 1.5 0 0 1 1.5 1.5v11a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 19.5v-11A1.5 1.5 0 0 1 2.5 7zM4.5 10v1.8h2.6V18h1.8v-6.2h2.6V10z"
      />
    </svg>
  );
}

/** Discord's mark, drawn plainly in one colour. */
export function DiscordMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path
        fillRule="evenodd"
        d="M19.6 5.2a17.4 17.4 0 0 0-4.3-1.3l-.6 1.1a16 16 0 0 0-5.4 0l-.6-1.1a17.4 17.4 0 0 0-4.3 1.3C1.7 9.3 1 13.2 1.3 17.1a17.5 17.5 0 0 0 5.3 2.7l1.2-1.9a11 11 0 0 1-1.8-.9l.4-.3a12.5 12.5 0 0 0 11.2 0l.4.3a11 11 0 0 1-1.8.9l1.2 1.9a17.5 17.5 0 0 0 5.3-2.7c.5-4.5-.8-8.4-3.1-11.9zM8.6 15.5c-1 0-1.9-1-1.9-2.1s.8-2.1 1.9-2.1 1.9 1 1.9 2.1-.8 2.1-1.9 2.1zm6.8 0c-1 0-1.9-1-1.9-2.1s.8-2.1 1.9-2.1 1.9 1 1.9 2.1-.8 2.1-1.9 2.1z"
      />
    </svg>
  );
}

/** Shortcut's mark (Simple Icons, CC0) in one colour, like the others here. */
export function ShortcutMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M7.665.545H24L16.604 8.44l7.254 7.036-7.473 7.978L0 23.451l7.427-7.929L.202 8.514Zm1.095 16.27-4.476 4.78 9.406.002Zm7.19 4.387 5.304-5.663-5.92-5.742-5.304 5.663ZM14 8.503 8.11 2.788 2.805 8.452l5.892 5.714Zm1.27-1.356 4.445-4.745h-9.336Z" />
    </svg>
  );
}

/** GitLab's tanuki in one colour, like the others here. */
export function GitlabMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" fill="currentColor" className={className} aria-hidden>
      <path d="m31.46 12.78-.04-.12-4.35-11.35A1.14 1.14 0 0 0 25.94.6c-.24 0-.47.1-.66.24-.19.15-.33.36-.39.6l-2.94 9h-11.9l-2.94-9A1.14 1.14 0 0 0 6.07.58a1.15 1.15 0 0 0-1.14.72L.58 12.68l-.05.11a8.1 8.1 0 0 0 2.68 9.34l.02.01.04.03 6.63 4.97 3.28 2.48 2 1.52a1.35 1.35 0 0 0 1.62 0l2-1.52 3.28-2.48 6.67-5h.02a8.09 8.09 0 0 0 2.7-9.36Z" />
    </svg>
  );
}

/** ClickUp's mark (Simple Icons, CC0) in one colour, like the others here. */
export function ClickupMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M2 18.439l3.69-2.828c1.961 2.56 4.044 3.739 6.363 3.739 2.307 0 4.33-1.166 6.203-3.704L22 18.405C19.298 22.065 15.941 24 12.053 24 8.178 24 4.788 22.078 2 18.439zM12.04 6.15l-6.568 5.66-3.036-3.52L12.055 0l9.543 8.296-3.05 3.509z" />
    </svg>
  );
}

/** Trello's mark (Simple Icons, CC0) in one colour, like the others here. */
export function TrelloMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M21.147 0H2.853A2.86 2.86 0 0 0 0 2.853v18.294A2.86 2.86 0 0 0 2.853 24h18.294A2.86 2.86 0 0 0 24 21.147V2.853A2.86 2.86 0 0 0 21.147 0zM10.34 17.287a.953.953 0 0 1-.953.953h-4a.954.954 0 0 1-.954-.953V5.38a.953.953 0 0 1 .954-.953h4a.954.954 0 0 1 .953.953zm9.233-5.467a.944.944 0 0 1-.953.947h-4a.947.947 0 0 1-.953-.947V5.38a.953.953 0 0 1 .953-.953h4a.954.954 0 0 1 .953.953z" />
    </svg>
  );
}

/** Asana's mark, three dots, in one colour like the others here. */
export function AsanaMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <circle cx="12" cy="6.2" r="5.2" />
      <circle cx="5.2" cy="17.8" r="5.2" />
      <circle cx="18.8" cy="17.8" r="5.2" />
    </svg>
  );
}

/** Zendesk's mark (Simple Icons, CC0) in one colour, like the others here. */
export function ZendeskMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M12.914 2.904V16.29L24 2.905H12.914zM0 2.906C0 5.966 2.483 8.45 5.543 8.45s5.542-2.484 5.543-5.544H0zm11.086 4.807L0 21.096h11.086V7.713zm7.37 7.84c-3.063 0-5.542 2.48-5.542 5.543H24c0-3.06-2.48-5.543-5.543-5.543z" />
    </svg>
  );
}

/** Intercom's mark (Simple Icons, CC0) in one colour, like the others here. */
export function IntercomMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M21 0H3C1.343 0 0 1.343 0 3v18c0 1.658 1.343 3 3 3h18c1.658 0 3-1.342 3-3V3c0-1.657-1.342-3-3-3zm-5.801 4.399c0-.44.36-.8.802-.8.44 0 .8.36.8.8v10.688c0 .442-.36.801-.8.801-.443 0-.802-.359-.802-.801V4.399zM11.2 3.994c0-.44.357-.799.8-.799s.8.359.8.799v11.602c0 .44-.357.8-.8.8s-.8-.36-.8-.8V3.994zm-4 .405c0-.44.359-.8.799-.8.443 0 .802.36.802.8v10.688c0 .442-.36.801-.802.801-.44 0-.799-.359-.799-.801V4.399zM3.199 6c0-.442.36-.8.802-.8.44 0 .799.358.799.8v7.195c0 .441-.359.8-.799.8-.443 0-.802-.36-.802-.8V6zM20.52 18.202c-.123.105-3.086 2.593-8.52 2.593-5.433 0-8.397-2.486-8.521-2.593-.335-.288-.375-.792-.086-1.128.285-.334.79-.375 1.125-.09.047.041 2.693 2.211 7.481 2.211 4.848 0 7.456-2.186 7.479-2.207.334-.289.839-.25 1.128.086.289.336.25.84-.086 1.128zm.281-5.007c0 .441-.36.8-.801.8-.441 0-.801-.36-.801-.8V6c0-.442.361-.8.801-.8.441 0 .801.357.801.8v7.195z" />
    </svg>
  );
}

/** Notion's mark, drawn as an N in a page, in one colour like the others here. */
export function NotionMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M5 2h11.5L21 6.2V19a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3V5a3 3 0 0 1 3-3zm0 2a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1V7.1L15.7 4zm2.5 3.5h2.1l4.4 6.4V7.5h2v9h-2.1L9.5 10.1v6.4h-2z" />
    </svg>
  );
}

/** monday.com's mark, drawn as two slanted strokes and a dot, in one colour like the others here. */
export function MondayMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M2.6 18.6a2.3 2.3 0 0 1-2-3.5l4.3-6.8a2.3 2.3 0 1 1 3.9 2.5l-4.3 6.8a2.3 2.3 0 0 1-1.9 1z" />
      <path d="M9.9 18.6a2.3 2.3 0 0 1-2-3.5l4.3-6.8a2.3 2.3 0 1 1 3.9 2.5l-4.3 6.8a2.3 2.3 0 0 1-1.9 1z" />
      <circle cx="20.6" cy="16.3" r="2.4" />
    </svg>
  );
}

/** Wrike's mark, a check mark drawn as a bold tick, in one colour like the others here. */
export function WrikeMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <path fill="currentColor" d="M2.5 11.2 6 7.8l4.4 4.4L18 4.6l3.5 3.5-11.1 11.1z" />
    </svg>
  );
}

/** Basecamp's mark, a circle with a hill rising across its lower half, in one colour like the others here. */
export function BasecampMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" strokeWidth="2" />
      <path
        fill="currentColor"
        d="M2.6 13.2c2-1.4 3.4-2.3 4.7-2.3 2.2 0 2.9 2.4 4.6 2.4 1.6 0 2.6-4.3 4.4-4.3 1.7 0 3.2 2.3 5.1 4.1A9.5 9.5 0 0 1 2.6 13.2z"
      />
    </svg>
  );
}

/** Teamwork's mark, a lowercase t with a dot beside it, in one colour like the others here. */
export function TeamworkMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <path
        fill="currentColor"
        d="M7.5 3h3.2v4.3H15v3.1h-4.3v5.3c0 1.3.6 1.9 1.8 1.9.9 0 1.7-.3 2.4-.7l.9 2.9c-1.1.7-2.5 1.2-4 1.2-3 0-4.3-1.8-4.3-4.8v-5.8H5.3V7.3h2.2z"
      />
      <circle fill="currentColor" cx="18.6" cy="17.6" r="2.2" />
    </svg>
  );
}

/** The logo of the tool a delivery or destination belongs to. */
export function ProviderMark({ provider, className }: { provider: IntegrationProvider; className?: string }) {
  switch (provider) {
    case "github":
      return <GithubMark className={className} />;
    case "azure-devops":
      return <AzureDevopsMark className={className} />;
    case "slack":
      return <SlackMark className={className} />;
    case "linear":
      return <LinearMark className={className} />;
    case "gitlab":
      return <GitlabMark className={className} />;
    case "jira":
      return <JiraMark className={className} />;
    case "webhook":
      return <Webhook className={className} aria-hidden />;
    case "teams":
      return <TeamsMark className={className} />;
    case "discord":
      return <DiscordMark className={className} />;
    case "shortcut":
      return <ShortcutMark className={className} />;
    case "clickup":
      return <ClickupMark className={className} />;
    case "trello":
      return <TrelloMark className={className} />;
    case "asana":
      return <AsanaMark className={className} />;
    case "zendesk":
      return <ZendeskMark className={className} />;
    case "intercom":
      return <IntercomMark className={className} />;
    case "notion":
      return <NotionMark className={className} />;
    case "monday":
      return <MondayMark className={className} />;
    case "basecamp":
      return <BasecampMark className={className} />;
    case "wrike":
      return <WrikeMark className={className} />;
    case "teamwork":
      return <TeamworkMark className={className} />;
  }
}

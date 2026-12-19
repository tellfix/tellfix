import type { TeamMember } from "@tellfix/shared";

/** What picking a teammate from the @ list puts in the draft: their email's
 *  local part (the backend also finds mentions by it). */
export function mentionHandle(member: Pick<TeamMember, "email" | "name">): string {
  return member.email.split("@")[0] || member.name?.replace(/\s+/g, "") || member.email;
}

/** The picked teammates whose `@handle` is still in the body: one picked and
 *  then deleted from the draft is not mentioned, so isn't emailed. */
export function mentionsInBody(body: string, pickedIds: readonly string[], members: readonly TeamMember[]): string[] {
  return pickedIds.filter((id) => {
    const member = members.find((m) => m.userId === id);
    if (!member) return false;
    const handle = mentionHandle(member).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // a sentence may end right after it ("thanks @alice."); a longer handle may not
    return new RegExp(`(?:^|\\s)@${handle}(?!\\.?[a-zA-Z0-9_-])`, "i").test(body);
  });
}

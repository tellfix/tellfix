import { env } from "../src/env.ts";
import { generateProjectKey } from "../src/lib/projectKey.ts";
import { getStore } from "../src/store/index.ts";

/**
 * Seeds one Account owning a Team with an empty project into the database
 * reset-e2e-db.ts just recreated, for a browser test that starts from
 * Settings. Prints the project's id and key and the Account's email as JSON
 * on stdout, then exits.
 */
export function seedProject(who: { email: string; name: string; team: string; project: string }) {
  seed(who).then(
    () => process.exit(0),
    (err: unknown) => {
      console.error(err);
      process.exit(1);
    },
  );
}

async function seed(who: { email: string; name: string; team: string; project: string }) {
  // the same rule as reset-e2e-db.ts: only an e2e database (tellfix_e2e_<checkout>)
  if (!/(^|_)e2e(_|$)/.test(new URL(env.DATABASE_URL).pathname.slice(1))) {
    throw new Error("an e2e seed runs only on an e2e database");
  }
  const store = getStore();
  const adapter = store.auth.adapter();
  if (!adapter.createUser) throw new Error("auth adapter cannot create users");
  const user = await adapter.createUser({
    id: crypto.randomUUID(),
    email: who.email,
    emailVerified: null,
    name: who.name,
  });
  const team = await store.teams.create({ name: who.team, ownerId: user.id });
  const project = await store.projects.create({
    teamId: team.id,
    name: who.project,
    key: generateProjectKey(),
    allowedOrigins: [],
  });
  console.log(JSON.stringify({ projectId: project.id, projectKey: project.key, email: who.email }));
}

/**
 * Guard for destructive test setup: tests may only wipe a database whose name ends in `_test`.
 * 21.12.2026: the Postgres repo contract ran `DROP SCHEMA public CASCADE` against a production
 * database because DATABASE_URL pointed there.
 */
export function assertTestDatabase(url: string): void {
  let name: string;
  try {
    name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  } catch {
    throw new Error("Test-DB-Schutz: DATABASE_URL ist keine gültige Postgres-URL; nichts gelöscht.");
  }
  if (!/_test$/.test(name)) {
    throw new Error(
      `Test-DB-Schutz: Datenbank "${name || "(leer)"}" endet nicht auf _test; DROP SCHEMA verweigert.`,
    );
  }
}

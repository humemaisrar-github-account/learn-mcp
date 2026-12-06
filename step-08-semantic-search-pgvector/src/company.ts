export async function listSignInCompanies(database: D1Database, userId: string) {
  const personalId = `personal-${userId}`;
  // D1 executes the batch atomically. Create the membership only when the company is new.
  await database.batch([
    database.prepare('INSERT INTO "organization" (id, name, slug, "createdAt") VALUES (?, ?, ?, CURRENT_TIMESTAMP) ON CONFLICT(id) DO NOTHING')
      .bind(personalId, "Personal company", personalId),
    database.prepare('INSERT INTO "member" (id, "organizationId", "userId", role, "createdAt") SELECT ?, ?, ?, ?, CURRENT_TIMESTAMP WHERE changes() = 1')
      .bind(personalId, personalId, userId, "owner"),
  ]);

  return listMemberCompanies(database, userId);
}

export async function listMemberCompanies(database: D1Database, userId: string) {
  const { results } = await database.prepare(
    'SELECT o.id, o.name FROM "organization" o JOIN "member" m ON m."organizationId" = o.id WHERE m."userId" = ? ORDER BY o.name, o.id',
  ).bind(userId).all<{ id: string; name: string }>();
  return results;
}

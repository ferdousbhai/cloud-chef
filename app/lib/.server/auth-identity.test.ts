import { describe, expect, it } from 'vitest';
import { controlPlaneDatabase, createProvenEmailUser } from '~/test/control-plane-d1';
import { upsertVerifiedEmailUser } from './auth';
import { IdentityConflictError } from './identity-conflict-error';

describe('signing in with Google', () => {
  it('treats email addresses case-insensitively', async () => {
    const { db } = controlPlaneDatabase();
    const first = await createProvenEmailUser(db, 'sam@acme.com');
    const second = await upsertVerifiedEmailUser(db, { email: 'Sam@Acme.com', googleSubject: 'g-sam' });
    expect(second.id).toBe(first.id);
  });

  it('signs in by google_subject even if the user later changed their email at Google', async () => {
    const { db } = controlPlaneDatabase();
    const first = await upsertVerifiedEmailUser(db, {
      email: 'sam@acme.com',
      name: 'Sam',
      googleSubject: 'g-sam',
    });
    const second = await upsertVerifiedEmailUser(db, {
      email: 'sam.new@gmail.com',
      name: 'Sam Updated',
      image: 'https://example.com/avatar.png',
      googleSubject: 'g-sam',
    });
    expect(second).toEqual({
      id: first.id,
      email: 'sam@acme.com',
      name: 'Sam Updated',
      image: 'https://example.com/avatar.png',
    });
  });

  it('links an existing legacy account seamlessly on first Google sign-in', async () => {
    const { database, db } = controlPlaneDatabase();
    database.exec(`
      INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, cloudflare_subject)
        VALUES ('legacy-1', 'Ferdous', 'ferdous@acme.com', 1, 1, 1, 'cf-1');
    `);
    const signedIn = await upsertVerifiedEmailUser(db, {
      email: 'ferdous@acme.com',
      name: 'Ferdous',
      googleSubject: 'g-ferdous',
    });
    expect(signedIn.id).toBe('legacy-1');
    expect(
      database
        .prepare('SELECT google_subject, email_proven_at IS NOT NULL AS proven FROM "user" WHERE id = ?')
        .get('legacy-1'),
    ).toEqual({ google_subject: 'g-ferdous', proven: 1 });
  });

  it('refuses a different Google subject claiming an email already linked to another Google account', async () => {
    const { db } = controlPlaneDatabase();
    await upsertVerifiedEmailUser(db, { email: 'sam@acme.com', googleSubject: 'g-sam-1' });
    await expect(
      upsertVerifiedEmailUser(db, { email: 'sam@acme.com', googleSubject: 'g-sam-2' }),
    ).rejects.toBeInstanceOf(IdentityConflictError);
  });

  it('makes a new account for a new Google user and marks email proven', async () => {
    const { database, db } = controlPlaneDatabase();
    const kim = await upsertVerifiedEmailUser(db, {
      email: 'kim@acme.com',
      name: 'Kim',
      googleSubject: 'g-kim',
    });
    expect(kim).toMatchObject({ email: 'kim@acme.com', name: 'Kim' });
    expect(
      database
        .prepare('SELECT email_proven_at IS NOT NULL AS proven, google_subject FROM "user" WHERE id = ?')
        .get(kim.id),
    ).toEqual({ proven: 1, google_subject: 'g-kim' });
  });

  it('names a new account without a name by its address before the @, as the person wrote it', async () => {
    const { db } = controlPlaneDatabase();
    await expect(upsertVerifiedEmailUser(db, { email: 'Sara.Ahmed@Acme.com' })).resolves.toMatchObject({
      email: 'sara.ahmed@acme.com',
      name: 'Sara.Ahmed',
    });
  });
});

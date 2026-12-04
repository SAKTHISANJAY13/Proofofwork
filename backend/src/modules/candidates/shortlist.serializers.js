/**
 * What members of an organization see of their shortlist and notes (allow-list).
 */

/** A candidate who may no longer be seen: only what is needed to remove the entry. */
export const toUnavailableEntry = (entry) => ({
  studentId: String(entry.studentId),
  available: false,
  savedAt: entry.createdAt,
});

export const toSavedEntry = ({ entry, seen, savedBy, noteCount, skills }) => ({
  studentId: String(entry.studentId),
  available: true,
  savedAt: entry.createdAt,
  savedBy,
  noteCount,
  fullName: seen.user.fullName,
  headline: seen.profile.headline ?? null,
  institution: seen.profile.education?.institution ?? null,
  graduationYear: seen.profile.education?.graduationYear ?? null,
  skills,
});

export const toSavedSkill = (skill, status) => ({ name: skill.name, slug: skill.slug, status });

/** `author` is null for someone no longer in the organization. */
export const toNoteView = (note, { author, viewerId }) => ({
  id: String(note._id),
  body: note.body,
  author,
  mine: String(note.authorId) === String(viewerId),
  createdAt: note.createdAt,
  editedAt: note.editedAt ?? null,
  revision: note.revision,
});

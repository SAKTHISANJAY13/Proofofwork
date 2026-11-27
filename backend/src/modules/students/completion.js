/**
 * Profile completion (P4-12): five equally weighted checklist items.
 *
 * This measures how complete the PROFILE is. It is not a measure of technical
 * proficiency and must never feed into skill evidence or candidate ranking.
 */
export const BIO_MIN_FOR_COMPLETION = 50;
export const SKILLS_MIN_FOR_COMPLETION = 3;

export function computeCompletion({ profile, claimsCount }) {
  const items = [
    { key: 'headline', label: 'Add a headline', done: Boolean(profile?.headline) },
    {
      key: 'education',
      label: 'Add your education',
      done: Boolean(
        profile?.education?.institution &&
        profile?.education?.degree &&
        profile?.education?.graduationYear,
      ),
    },
    {
      key: 'bio',
      label: `Write a short bio (at least ${BIO_MIN_FOR_COMPLETION} characters)`,
      done: (profile?.bio?.length ?? 0) >= BIO_MIN_FOR_COMPLETION,
    },
    {
      key: 'links',
      label: 'Add a GitHub, LinkedIn or portfolio link',
      done: Boolean(
        profile?.links?.github || profile?.links?.linkedin || profile?.links?.portfolio,
      ),
    },
    {
      key: 'skills',
      label: `Claim at least ${SKILLS_MIN_FOR_COMPLETION} skills`,
      done: claimsCount >= SKILLS_MIN_FOR_COMPLETION,
    },
  ];
  const percent = (items.filter((i) => i.done).length / items.length) * 100;
  return { percent, items };
}

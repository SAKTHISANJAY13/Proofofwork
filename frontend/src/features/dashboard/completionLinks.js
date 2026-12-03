/** Where on the profile page each completion item is done. */
const ANCHORS = {
  headline: 'basic',
  bio: 'basic',
  education: 'education',
  links: 'links',
  skills: 'skills',
};

export const completionLink = (key) =>
  ANCHORS[key] ? `/student/profile#${ANCHORS[key]}` : '/student/profile';

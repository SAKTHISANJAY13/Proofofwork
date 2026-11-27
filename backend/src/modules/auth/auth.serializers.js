/**
 * The only shape in which a user leaves the API (allow-list). passwordHash, tokens
 * and internal timestamps can never be emitted because they are never copied here.
 */
export function toUserView(user) {
  return {
    id: String(user._id),
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    status: user.status,
    emailVerified: Boolean(user.emailVerifiedAt),
  };
}

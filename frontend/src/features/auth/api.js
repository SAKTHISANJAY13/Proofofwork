import { http } from '../../services/http.js';

/** Auth endpoints (docs/api-contracts.md, A1–A11 and U1). Components never call http directly. */
export const authApi = {
  me: async () => (await http.get('/auth/me')).data.data,
  register: async (body) => (await http.post('/auth/register', body)).data.data,
  login: async (body) => (await http.post('/auth/login', body)).data.data,
  logout: () => http.post('/auth/logout'),
  verifyEmail: (token) => http.post('/auth/verify-email', { token }),
  resendVerification: () => http.post('/auth/verify-email/resend'),
  forgotPassword: (email) => http.post('/auth/forgot-password', { email }),
  resetPassword: (token, newPassword) => http.post('/auth/reset-password', { token, newPassword }),
  changePassword: async (body) => (await http.post('/auth/change-password', body)).data.data,
  deleteAccount: (password) => http.delete('/users/me', { data: { password, confirm: 'DELETE' } }),
};

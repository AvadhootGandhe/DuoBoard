export function validateSignup(username: string, password: string, confirmPassword: string) {
  const normalizedUsername = username.trim();
  if (!/^[A-Za-z0-9_-]{3,24}$/.test(normalizedUsername)) {
    return "Username must be 3–24 characters and use only letters, numbers, underscores, or hyphens.";
  }
  if (password.length < 8) {
    return "Password must be at least 8 characters.";
  }
  if (password !== confirmPassword) {
    return "Passwords do not match.";
  }
  return "";
}

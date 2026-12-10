export function getTestUser() {
  const password = process.env.TEST_USER_PASSWORD;
  if (!password) {
    throw new Error("TEST_USER_PASSWORD manquant (compte de test, ne pas committer)");
  }
  return {
    email: process.env.TEST_USER_EMAIL ?? "agent-edeb3086@test.local",
    password,
    name: process.env.TEST_USER_NAME ?? "Test Agent",
  };
}

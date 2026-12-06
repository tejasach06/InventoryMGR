import { expect, type Page } from '@playwright/test';

export const ADMIN_EMAIL = process.env.INVENTORYMGR_INITIAL_ADMIN_EMAIL ?? 'admin@example.local';
export const ADMIN_PASSWORD = process.env.INVENTORYMGR_INITIAL_ADMIN_PASSWORD ?? 'change-me-before-use';

export async function setupInitialAdmin(
  page: Page,
  email = ADMIN_EMAIL,
  password = ADMIN_PASSWORD,
): Promise<boolean> {
  await page.goto('/login');
  const setupButton = page.getByRole('button', { name: 'Create admin account' });
  const signInButton = page.getByRole('button', { name: 'Sign in', exact: true });
  await expect(setupButton.or(signInButton)).toBeVisible();

  if (await setupButton.isVisible().catch(() => false)) {
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByLabel('Confirm password').fill(password);
    await setupButton.click();
    return true;
  }
  return false;
}

export async function submitLogin(
  page: Page,
  email = ADMIN_EMAIL,
  password = ADMIN_PASSWORD,
): Promise<void> {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

export async function loginAsAdmin(page: Page, options?: { timeout?: number }): Promise<void> {
  if (!(await setupInitialAdmin(page))) {
    await submitLogin(page);
  }
  await expect(page).toHaveURL(
    /\/inventory$/,
    options?.timeout !== undefined ? { timeout: options.timeout } : undefined,
  );
}

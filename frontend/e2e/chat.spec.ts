import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { expectNoHorizontalOverflow, expectNoSeriousA11yViolations } from './support/a11y';
import { loginViaApi, type E2eLogin } from './support/auth';
import { shoot } from './support/screens';

const AREA = 'chat';

interface Fresh {
  login: E2eLogin;
  conversationId: string;
}

/**
 * Signs a customer in and opens a brand-new conversation for this test (the backend is shared and already played
 * every scenario): the chat resumes the conversation stored for the tab, so the test owns its transcript.
 */
async function freshConversation(page: Page, email: string): Promise<Fresh> {
  const login = await loginViaApi(page, email);
  const res = await page.request.post('/api/chat/session', {
    data: { new: true },
    headers: { Authorization: `Bearer ${login.access_token}` },
  });
  expect(res.ok(), `new conversation for ${email}`).toBeTruthy();
  const body = (await res.json()) as { conversation: { id: string } };
  const conversationId = body.conversation.id;
  await page.addInitScript(
    ([key, value]) => {
      if (!window.sessionStorage.getItem('cs.e2e.chatSeeded')) {
        window.sessionStorage.setItem(key, value);
        window.sessionStorage.setItem('cs.e2e.chatSeeded', '1');
      }
    },
    [`cs.chat.conversation:${login.user.customer_id ?? ''}`, conversationId] as const,
  );
  return { login, conversationId };
}

function composer(page: Page) {
  return page.getByRole('textbox', { name: /^(Pesan|Message)$/ });
}

async function say(page: Page, text: string) {
  await composer(page).fill(text);
  await composer(page).press('Enter');
}

/** The newest AI answer bubble (completed, with text). */
function transcript(page: Page) {
  return page.getByRole('region', { name: /^(Percakapan dengan|Conversation with)/ });
}

async function waitForLive(page: Page) {
  await expect(page.getByText(/^(Tersambung|Connected)$/)).toBeVisible({ timeout: 20_000 });
}

function shotName(info: TestInfo, name: string) {
  return name;
}

test.describe('customer chat', () => {
  test('order status: the AI asks which order, the pick-order button answers it', async ({ page }, info) => {
    await freshConversation(page, 'budi@example.com');
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 2, name: /Halo Budi|Hi Budi/ })).toBeVisible();
    await waitForLive(page);
    await shoot(page, info, AREA, shotName(info, 'welcome-id'));

    await page.getByRole('button', { name: /Pesanan saya di mana\?/ }).click();
    const chip = page.getByRole('button', { name: /ORD-10001/ });
    await expect(chip).toBeVisible({ timeout: 30_000 });
    await chip.click();
    await expect(transcript(page).getByText('ORD-10001', { exact: false }).last()).toBeVisible();
    await expect(page.getByText(/Kopi Senja Selatan/).last()).toBeVisible({ timeout: 30_000 });
    await expectNoHorizontalOverflow(page);
    await shoot(page, info, AREA, 'order-status-id');
    await expectNoSeriousA11yViolations(page);
  });
});

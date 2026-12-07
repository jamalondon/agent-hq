import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockFetch } from '../test/fixtures';
import { LoginPage } from './LoginPage';

const owner = { id: 'u1', username: 'jamal', role: 'owner' as const };

afterEach(() => vi.unstubAllGlobals());

async function fillPasswordStep(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Username'), ' jamal ');
  await user.type(screen.getByLabelText('Password'), 'correct horse');
  await user.click(screen.getByRole('button', { name: 'Next' }));
}

describe('LoginPage', () => {
  it('collects password first, then sends username + password + code in ONE request', async () => {
    const { fn, calls } = mockFetch({ 'POST /api/auth/login': () => ({ body: { user: owner } }) });
    vi.stubGlobal('fetch', vi.fn(fn));
    const onLoggedIn = vi.fn();
    const user = userEvent.setup();
    render(<LoginPage onLoggedIn={onLoggedIn} />);

    await fillPasswordStep(user);
    expect(calls).toHaveLength(0); // nothing sent before the code
    expect(screen.getByText('jamal')).toBeInTheDocument();

    const code = screen.getByLabelText('6-digit code');
    expect(code).toHaveAttribute('autocomplete', 'one-time-code');
    expect(code).toHaveAttribute('inputmode', 'numeric');
    await user.type(code, '12a3456');
    expect(code).toHaveValue('123456');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => expect(onLoggedIn).toHaveBeenCalledWith(owner));
    expect(calls).toEqual([{ method: 'POST', url: '/api/auth/login', body: { username: 'jamal', password: 'correct horse', totp: '123456' } }]);
  });

  it('shows one generic error on 401 and clears the code', async () => {
    const { fn } = mockFetch({ 'POST /api/auth/login': () => ({ status: 401, body: { statusCode: 401, message: 'Invalid credentials' } }) });
    vi.stubGlobal('fetch', vi.fn(fn));
    const user = userEvent.setup();
    render(<LoginPage onLoggedIn={vi.fn()} />);
    await fillPasswordStep(user);
    await user.type(screen.getByLabelText('6-digit code'), '000000');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Check your username, password and code');
    expect(screen.getByLabelText('6-digit code')).toHaveValue('');
  });

  it('explains rate limiting (429)', async () => {
    const { fn } = mockFetch({ 'POST /api/auth/login': () => ({ status: 429, body: { statusCode: 429, message: 'Too Many Requests' } }) });
    vi.stubGlobal('fetch', vi.fn(fn));
    const user = userEvent.setup();
    render(<LoginPage onLoggedIn={vi.fn()} />);
    await fillPasswordStep(user);
    await user.type(screen.getByLabelText('6-digit code'), '111111');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many attempts');
  });

  it('validates locally without calling the hub', async () => {
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    const user = userEvent.setup();
    render(<LoginPage onLoggedIn={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('alert')).toHaveTextContent('username and password');
    await fillPasswordStep(user);
    await user.type(screen.getByLabelText('6-digit code'), '123');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(screen.getByRole('alert')).toHaveTextContent('6-digit code');
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
    expect(f).not.toHaveBeenCalled();
  });
});

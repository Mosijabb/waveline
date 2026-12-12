import { render, screen, fireEvent } from '@testing-library/react';
import App from './App';

beforeEach(() => localStorage.clear());

test('renders the empty state with an upload control', () => {
  render(<App />);
  expect(screen.getByText('Waveline')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /upload audio/i })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /choose an audio file/i })).toBeInTheDocument();
});

test('shows settings on first run and stores a trimmed API key', () => {
  render(<App />);
  const input = screen.getByLabelText(/groq api key/i);
  fireEvent.change(input, { target: { value: '  gsk_test  ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(localStorage.getItem('groq_key')).toBe('gsk_test');
  expect(screen.queryByLabelText(/groq api key/i)).not.toBeInTheDocument();
});

test('rejects non-audio files', () => {
  render(<App />);
  const fileInput = document.querySelector('input[type=file]');
  const file = new File(['hello'], 'notes.txt', { type: 'text/plain' });
  fireEvent.change(fileInput, { target: { files: [file] } });
  expect(screen.getByText(/does not look like an audio file/i)).toBeInTheDocument();
});

test('settings store the chosen model and language', () => {
  render(<App />);
  fireEvent.change(screen.getByLabelText(/groq api key/i), { target: { value: 'gsk_x' } });
  fireEvent.change(screen.getByLabelText(/transcription model/i), { target: { value: 'whisper-large-v3-turbo' } });
  fireEvent.change(screen.getByLabelText(/spoken language/i), { target: { value: 'auto' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(localStorage.getItem('groq_model')).toBe('whisper-large-v3-turbo');
  expect(localStorage.getItem('stt_lang')).toBe('auto');
});

test('Test checks the key against Groq and reports the result', async () => {
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ data: [{ id: 'whisper-large-v3' }] }) }));
  render(<App />);
  fireEvent.change(screen.getByLabelText(/groq api key/i), { target: { value: 'gsk_live' } });
  fireEvent.click(screen.getByRole('button', { name: 'Test' }));
  expect(await screen.findByText(/key works; model available/i)).toBeInTheDocument();
  expect(global.fetch).toHaveBeenCalledWith('https://api.groq.com/openai/v1/models', { headers: { Authorization: 'Bearer gsk_live' } });
  delete global.fetch;
});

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

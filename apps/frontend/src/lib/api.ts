const envApiUrl = (import.meta as { env?: { VITE_API_URL?: string } })?.env?.VITE_API_URL?.trim();
const devPorts = new Set(['5173', '4173']);

const inferApiUrl = () => {
  if (envApiUrl) return envApiUrl;
  if (typeof window === 'undefined') return 'http://localhost:3001';
  const port = window.location.port;
  if (port && !devPorts.has(port)) {
    return window.location.origin;
  }
  return 'http://localhost:3001';
};

export const API_URL = inferApiUrl();

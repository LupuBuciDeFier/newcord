import { useEffect, useState } from 'react';
import { io } from 'socket.io-client';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

export default function App() {
  const [token, setToken] = useState(localStorage.getItem('newcord_token') || '');
  const [user, setUser] = useState(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [socket, setSocket] = useState(null);
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState('');

  async function handleLogin(e) {
    e.preventDefault();
    setError('');
    try {
      const res = await fetch(`${API_URL}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Eroare la autentificare');
        return;
      }
      localStorage.setItem('newcord_token', data.token);
      setToken(data.token);
      setUser(data.user);
    } catch {
      setError('Nu mă pot conecta la server.');
    }
  }

  useEffect(() => {
    if (!token) return;

    fetch(`${API_URL}/messages`, {
      headers: { Authorization: `Bearer ${token}` }
    })
      .then((r) => (r.ok ? r.json() : []))
      .then((rows) => {
        if (Array.isArray(rows)) setMessages(rows);
      })
      .catch(() => {});

    const s = io(API_URL, { auth: { token } });
    s.on('chat:message', (msg) => {
      setMessages((prev) => [...prev, msg]);
    });
    s.on('chat:error', (err) => {
      setError(err.error || 'Eroare chat');
    });
    setSocket(s);

    return () => {
      s.disconnect();
    };
  }, [token]);

  function sendMessage(e) {
    e.preventDefault();
    if (!text.trim() || !socket) return;
    socket.emit('chat:message', { content: text.trim() });
    setText('');
  }

  function logout() {
    localStorage.removeItem('newcord_token');
    setToken('');
    setUser(null);
    setMessages([]);
  }

  if (!token) {
    return (
      <div style={{ maxWidth: 360, margin: '60px auto', fontFamily: 'sans-serif' }}>
        <h2>Newcord Login</h2>
        <form onSubmit={handleLogin} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <input
            placeholder="Username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
          <input
            type="password"
            placeholder="Parolă"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <button type="submit">Intră</button>
        </form>
        {error && <p style={{ color: 'crimson' }}>{error}</p>}
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 640, margin: '24px auto', fontFamily: 'sans-serif' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h2>Newcord {user ? `(${user.username})` : ''}</h2>
        <button onClick={logout}>Ieși</button>
      </div>

      <div
        style={{
          border: '1px solid #ccc',
          borderRadius: 6,
          padding: 12,
          height: 360,
          overflowY: 'auto',
          marginBottom: 12
        }}
      >
        {messages.map((m) => (
          <div key={m.id || `${m.created_at}-${m.username}`} style={{ marginBottom: 8 }}>
            <strong>{m.username}</strong> [{m.role}]: {m.content}
          </div>
        ))}
      </div>

      <form onSubmit={sendMessage} style={{ display: 'flex', gap: 8 }}>
        <input
          style={{ flex: 1 }}
          placeholder="Scrie un mesaj..."
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit">Trimite</button>
      </form>
      {error && <p style={{ color: 'crimson' }}>{error}</p>}
    </div>
  );
}

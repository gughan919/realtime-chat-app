import React, { useEffect, useState } from 'react'
import axios from 'axios'
import { io } from 'socket.io-client'

const API = import.meta.env.VITE_API_URL || 'http://localhost:5000'

export default function App(){
  const [token, setToken] = useState(localStorage.getItem('token') || '')
  const [me, setMe] = useState(localStorage.getItem('username') || '')
  const [users, setUsers] = useState([])
  const [online, setOnline] = useState([])
  const [peer, setPeer] = useState('')
  const [messages, setMessages] = useState([])
  const [text, setText] = useState('')
  const [file, setFile] = useState(null)
  const [socket, setSocket] = useState(null)

  useEffect(() => {
    if(!token) return
    const s = io(API, { auth: { token } })
    setSocket(s)
    s.on('presence', setOnline)
    s.on('private-message', (msg) => {
      setMessages(m => [...m, msg])
    })
    return () => s.disconnect()
  }, [token])

  useEffect(() => {
    if (!token) return
    axios.get(API + '/api/users', { headers: { Authorization: 'Bearer ' + token } })
      .then(r => setUsers(r.data.users)).catch(() => {})
  }, [token])

  useEffect(() => {
    if(!token || !peer) return
    axios.get(`${API}/api/messages/${encodeURIComponent(peer)}`, { headers: { Authorization: 'Bearer ' + token } })
      .then(r => setMessages(r.data.messages)).catch(()=>{})
  }, [token, peer])

  useEffect(() => {
    if(!socket || !peer) return
    socket.emit('mark-read', { peer })
  }, [socket, peer, messages])

  async function handleSend(){
    if(!socket || (!text && !file)) return
    let fileUrl = null
    if(file){
      const form = new FormData()
      form.append('file', file)
      const r = await axios.post(API + '/api/upload', form, { headers: { Authorization: 'Bearer ' + token } })
      fileUrl = r.data.url
      setFile(null)
    }
    socket.emit('private-message', { to: peer, text, fileUrl })
    setText('')
  }

  if(!token){
    return <Auth onLogin={(t,u)=>{ setToken(t); setMe(u); localStorage.setItem('token', t); localStorage.setItem('username', u) }} />
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="header">
          <div>Logged in as <b>{me}</b></div>
          <button onClick={()=>{ localStorage.clear(); location.reload() }}>Logout</button>
        </div>
        <div className="users">
          {users.map(u => (
            <div key={u} className={'user ' + (peer===u?'active':'')} onClick={()=> setPeer(u)}>
              <span>{u}</span>
              {online.includes(u) && <span className="badge">online</span>}
            </div>
          ))}
        </div>
        <p className="note">Tip: Open two browsers and login as different users to test.</p>
      </aside>
      <main className="chat">
        <div className="chat-header">{peer || 'Select a user'}</div>
        <div className="messages">
          {messages.map(m => (
            <div key={m._id || m.createdAt + m.from} className={'msg ' + (m.from === me ? 'me':'' )}>
              {m.text && <div>{m.text}</div>}
              {m.fileUrl && <div><a href={m.fileUrl} target="_blank" rel="noreferrer">📎 File</a></div>}
              <small>{m.from} • {new Date(m.createdAt).toLocaleTimeString()}</small>
            </div>
          ))}
        </div>
        {peer && (
          <div className="composer">
            <input value={text} onChange={e=>setText(e.target.value)} placeholder="Type a message..." style={{flex:1}} />
            <input type="file" onChange={e=> setFile(e.target.files[0] || null)} />
            <button onClick={handleSend}>Send</button>
          </div>
        )}
      </main>
    </div>
  )
}

function Auth({ onLogin }){
  const [mode, setMode] = useState('login')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')

  async function submit(){
    const url = mode==='login' ? '/api/auth/login' : '/api/auth/register'
    try{
      const r = await axios.post(API + url, { username, password })
      onLogin(r.data.token, r.data.username)
    }catch(e){
      alert(e?.response?.data?.error || 'Error')
    }
  }
  return (
    <div className="login">
      <div className="panel">
        <h2>{mode==='login' ? 'Login' : 'Create account'}</h2>
        <input placeholder="Username" value={username} onChange={e=>setUsername(e.target.value)} />
        <input placeholder="Password" type="password" value={password} onChange={e=>setPassword(e.target.value)} />
        <button onClick={submit}>{mode==='login' ? 'Login' : 'Register'}</button>
        <button onClick={()=> setMode(mode==='login'?'register':'login')}>
          {mode==='login' ? 'Create an account' : 'Have an account? Login'}
        </button>
        <p className="note">Server: {API}</p>
      </div>
    </div>
  )
}

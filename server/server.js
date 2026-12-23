const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};

function getLanAddresses() {
  const all = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        all.push(net.address);
      }
    }
  }
  const isPrivate = (ip) =>
    /^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
  const filtered = all.filter(
    (ip) => !/^198\.(18|19)\./.test(ip) && !/^169\.254\./.test(ip)
  );
  const result = filtered.length ? filtered : all;
  return result.sort((a, b) => Number(isPrivate(b)) - Number(isPrivate(a)));
}

function createHttpServer(getPort) {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let pathname = decodeURIComponent(url.pathname);

    if (pathname === '/api/info') {
      res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ port: getPort(), lan: getLanAddresses() }));
      return;
    }

    if (pathname === '/') pathname = '/index.html';
    if (pathname === '/watch') pathname = '/watch.html';

    const filePath = path.join(PUBLIC_DIR, path.normalize(pathname));
    if (!filePath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      res.end(data);
    });
  });
}

function setupSignaling(server) {
  const wss = new WebSocketServer({ server, path: '/ws' });
  const rooms = new Map();

  const send = (ws, msg) => {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
  };

  const getRoom = (id) => {
    if (!rooms.has(id)) rooms.set(id, { host: null, viewers: new Map(), voice: new Map() });
    return rooms.get(id);
  };

  const voiceMembers = (room) =>
    [...room.voice.values()].map((p) => ({ id: p.ws.id, name: p.name, role: p.role }));

  const broadcastVoice = (room, msg) => {
    for (const p of room.voice.values()) send(p.ws, msg);
  };

  const leaveVoice = (ws, room) => {
    if (!room || !room.voice.has(ws.id)) return;
    room.voice.delete(ws.id);
    broadcastVoice(room, { type: 'voice-members', members: voiceMembers(room) });
  };

  const notifyViewerCount = (room) => {
    if (room.host) {
      send(room.host, { type: 'viewer-count', count: room.viewers.size });
    }
  };

  wss.on('connection', (ws) => {
    ws.id = crypto.randomBytes(6).toString('hex');
    ws.meta = null;

    ws.on('message', (raw, isBinary) => {
      if (isBinary) {
        if (!ws.meta) return;
        const room = rooms.get(ws.meta.room);
        if (!room || !room.voice.has(ws.id)) return;
        for (const p of room.voice.values()) {
          if (p.ws !== ws && p.ws.readyState === 1) p.ws.send(raw);
        }
        return;
      }

      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      if (msg.type === 'join') {
        const roomId = String(msg.room || '').trim();
        const role = msg.role === 'host' ? 'host' : 'viewer';
        if (!/^[A-Za-z0-9_-]{1,24}$/.test(roomId)) {
          send(ws, { type: 'error', message: '直播间号不合法' });
          return;
        }
        const room = getRoom(roomId);

        if (role === 'host') {
          if (room.host && room.host.readyState === 1) {
            send(ws, { type: 'error', message: '直播间号已被占用' });
            return;
          }
          room.host = ws;
          ws.meta = { role: 'host', room: roomId };
          send(ws, { type: 'joined', role, room: roomId });
          notifyViewerCount(room);
          for (const viewerId of room.viewers.keys()) {
            send(ws, { type: 'viewer-joined', viewerId });
          }
        } else {
          room.viewers.set(ws.id, ws);
          ws.meta = { role: 'viewer', room: roomId };
          send(ws, {
            type: 'joined',
            role,
            room: roomId,
            hostOnline: !!(room.host && room.host.readyState === 1),
          });
          if (room.host && room.host.readyState === 1) {
            send(room.host, { type: 'viewer-joined', viewerId: ws.id });
          }
          notifyViewerCount(room);
        }
        return;
      }

      if (msg.type === 'signal' && ws.meta) {
        const room = rooms.get(ws.meta.room);
        if (!room) return;

        if (ws.meta.role === 'host') {
          const viewer = room.viewers.get(msg.to);
          if (viewer) send(viewer, { type: 'signal', from: 'host', data: msg.data });
        } else {
          if (room.host) send(room.host, { type: 'signal', from: ws.id, data: msg.data });
        }
        return;
      }

      if (ws.meta && (msg.type === 'voice-join' || msg.type === 'voice-leave')) {
        const room = rooms.get(ws.meta.room);
        if (!room) return;

        if (msg.type === 'voice-join') {
          if (room.voice.has(ws.id)) return;
          const role = ws.meta.role;
          room.voice.set(ws.id, {
            ws,
            role,
            name: role === 'host' ? '主播' : '观众 ' + ws.id.slice(-4),
          });
          broadcastVoice(room, { type: 'voice-members', members: voiceMembers(room) });
        } else {
          leaveVoice(ws, room);
        }
      }
    });

    ws.on('close', () => {
      if (!ws.meta) return;
      const room = rooms.get(ws.meta.room);
      if (!room) return;

      leaveVoice(ws, room);

      if (ws.meta.role === 'host') {
        if (room.host === ws) room.host = null;
        for (const viewer of room.viewers.values()) {
          send(viewer, { type: 'host-left' });
        }
        if (room.viewers.size === 0) rooms.delete(ws.meta.room);
      } else {
        room.viewers.delete(ws.id);
        if (room.host && room.host.readyState === 1) {
          send(room.host, { type: 'viewer-left', viewerId: ws.id });
          notifyViewerCount(room);
        }
        if (!room.host && room.viewers.size === 0) rooms.delete(ws.meta.room);
      }
    });
  });

  const close = () => {
    for (const client of wss.clients) {
      try {
        client.terminate();
      } catch {}
    }
    wss.close();
  };

  return close;
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve(port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '0.0.0.0');
  });
}

async function createLiveServer({ startPort = 3000, maxTries = 20 } = {}) {
  let port = startPort;
  const server = createHttpServer(() => port);

  for (let i = 0; i < maxTries; i++) {
    try {
      await listen(server, port);
      break;
    } catch (err) {
      if (err.code !== 'EADDRINUSE' || i === maxTries - 1) throw err;
      port++;
    }
  }

  const closeSignaling = setupSignaling(server);

  const close = () =>
    new Promise((resolve) => {
      closeSignaling();
      server.close(() => resolve());
      setTimeout(resolve, 500);
    });

  return { server, port, lan: getLanAddresses(), close };
}

module.exports = { createLiveServer };

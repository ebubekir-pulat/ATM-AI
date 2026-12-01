import http from "node:http";
import { openDatabase } from "./db";
import { createApp } from "./app";
import { sweepSessions } from "./sessions";
import { attachRealtime, broadcastLockState } from "./realtime";
import { releaseAllForSession, sweepExpired } from "./lock";
import { DB_PATH, HOST, LAN_URLS, PORT } from "./config";

const db = openDatabase(DB_PATH);
const app = createApp({ db });
const server = http.createServer(app);
const io = attachRealtime(server, { db });

// Sweep expired lock leases every second
setInterval(() => {
  if (sweepExpired()) broadcastLockState();
}, 1000);

// Sweep sessions every 5 seconds, releasing locks of swept sessions
setInterval(() => {
  for (const session of sweepSessions()) {
    if (releaseAllForSession(session.id)) broadcastLockState();
  }
}, 5000);

server.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EADDRINUSE") {
    console.error(`Port ${PORT} is already in use. Stop the other process or set PORT.`);
    process.exit(1);
  }
  throw error;
});

server.listen(PORT, HOST, () => {
  console.log(`ATM running on http://localhost:${PORT}`);
  for (const address of LAN_URLS) {
    console.log(`  http://${address}:${PORT}`);
  }
});

// Ctrl-C stops the LAN demo all the time: close sockets, then the HTTP server
// (io.close() does both), then the database.
let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, shutting down.`);
  io.close(() => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
  });
}

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));

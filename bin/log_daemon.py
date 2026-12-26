import asyncio
import json
import os
import signal
import sqlite3
import sys
import time

SOCKET_PATH = '/tmp/hermes_log.sock'
DB_PATH = '/root/hermes-kore-fusion/data/logs.db'
BATCH_SIZE = 100
BATCH_FLUSH_INTERVAL = 0.5  # seconds

class LogAggregator:
    def __init__(self):
        self.batch = []
        self.running = True
        self.last_flush = time.time()

    def init_db(self):
        conn = sqlite3.connect(DB_PATH)
        c = conn.cursor()
        c.execute('''CREATE TABLE IF NOT EXISTS logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            trace_id TEXT,
            timestamp TEXT,
            source TEXT,
            raw TEXT,
            status TEXT,
            extra TEXT
        )''')
        c.execute('PRAGMA journal_mode=WAL;')
        c.execute('PRAGMA synchronous=NORMAL;')
        conn.commit()
        conn.close()

    def write_batch(self, batch):
        if not batch:
            return
        conn = sqlite3.connect(DB_PATH)
        c = conn.cursor()
        c.executemany('INSERT INTO logs (trace_id, timestamp, source, raw, status, extra) VALUES (?,?,?,?,?,?)', batch)
        conn.commit()
        conn.close()

    async def handle_client(self, reader, writer):
        addr = writer.get_extra_info('peername')
        print(f"[LogDaemon] Connexion de {addr}")
        try:
            while self.running:
                data = await reader.readline()
                if not data:
                    break
                try:
                    entry = json.loads(data.decode('utf-8'))
                    self.batch.append((
                        entry.get('trace_id', ''),
                        entry.get('timestamp', ''),
                        entry.get('source', ''),
                        entry.get('raw', '')[:5000],
                        entry.get('status', 'info'),
                        json.dumps(entry.get('extra', {}), ensure_ascii=False) if entry.get('extra') else None
                    ))
                    if len(self.batch) >= BATCH_SIZE:
                        self.write_batch(self.batch)
                        self.batch = []
                        print(f"[LogDaemon] Flush batch de {len(self.batch)} entrées")
                except json.JSONDecodeError as e:
                    print(f"[LogDaemon] Erreur JSON: {e} - data: {data[:100]}")
                except Exception as e:
                    print(f"[LogDaemon] Erreur traitement entry: {e}")
        except asyncio.IncompleteReadError:
            pass
        except ConnectionResetError:
            pass
        finally:
            # Flush remaining batch before closing
            if self.batch:
                self.write_batch(self.batch)
                self.batch = []
            print("[LogDaemon] Connexion fermée, batch flushé")
            writer.close()
            await writer.wait_closed()

    async def run(self):
        self.init_db()
        
        # Remove old socket if exists
        if os.path.exists(SOCKET_PATH):
            os.unlink(SOCKET_PATH)

        server = await asyncio.start_unix_server(
            self.handle_client, path=SOCKET_PATH)
        
        print(f"[LogDaemon] Démarré - Socket: {SOCKET_PATH}")
        
        # Periodic flush task
        async def periodic_flush():
            while self.running:
                await asyncio.sleep(BATCH_FLUSH_INTERVAL)
                if self.batch:
                    self.write_batch(self.batch)
                    self.batch = []
                    # print(f"[LogDaemon] Flush périodique de {len(self.batch)} entrées")

        flush_task = asyncio.create_task(periodic_flush())

        try:
            await asyncio.Future()  # run forever until cancelled
        except asyncio.CancelledError:
            pass
        finally:
            self.running = False
            if self.batch:
                self.write_batch(self.batch)
            flush_task.cancel()
            server.close()
            if os.path.exists(SOCKET_PATH):
                os.unlink(SOCKET_PATH)
            print("[LogDaemon] Arrêt propre")

if __name__ == '__main__':
    aggregator = LogAggregator()
    asyncio.run(aggregator.run())
import os as _kore_os
from pathlib import Path as _KorePath

# Root of the installation: KORE_ROOT when set, otherwise the folder that holds this worker tree.
KORE_ROOT = _kore_os.environ.get("KORE_ROOT") or str(_KorePath(__file__).resolve().parents[1])

import asyncio
import json
import os
import signal
import socket
import stat
import sqlite3
import sys
import time

SOCKET_PATH = '/tmp/hermes_log.sock'
DB_PATH = f'{KORE_ROOT}/data/logs.db'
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
        
        # Le fichier existant est remplacé seulement s'il reste un socket orphelin :
        # un démon déjà en écoute (connexion possible) ou un fichier ordinaire arrête le démarrage.
        if os.path.exists(SOCKET_PATH):
            if not stat.S_ISSOCK(os.lstat(SOCKET_PATH).st_mode):
                raise SystemExit(f"[LogDaemon] {SOCKET_PATH} existe et n'est pas un socket")
            try:
                with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as probe:
                    probe.connect(SOCKET_PATH)
                raise SystemExit(f"[LogDaemon] Un autre démon écoute déjà sur {SOCKET_PATH}")
            except (ConnectionRefusedError, FileNotFoundError):
                pass
            os.unlink(SOCKET_PATH)

        server = await asyncio.start_unix_server(
            self.handle_client, path=SOCKET_PATH)
        # Le socket reçoit les journaux de tout le système : réservé au compte du démon.
        os.chmod(SOCKET_PATH, 0o600)
        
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
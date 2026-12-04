"""Small development reloader for the Python standard-library server."""

from pathlib import Path
import subprocess
import signal
import sys
import time


def file_state():
    directory = Path(__file__).resolve().parent
    files = list(directory.glob("*.py")) + [directory / "schema.sql"]
    return {str(path): path.stat().st_mtime_ns for path in files if path.exists()}


def stop(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def watch():
    def interrupt(_signal, _frame):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, interrupt)
    root = Path(__file__).resolve().parent.parent
    process = subprocess.Popen([sys.executable, "-m", "server.app"], cwd=root)
    observed = file_state()
    try:
        while True:
            time.sleep(0.5)
            current = file_state()
            if current != observed:
                stop(process)
                process = subprocess.Popen(
                    [sys.executable, "-m", "server.app"], cwd=root
                )
                observed = current
    except KeyboardInterrupt:
        pass
    finally:
        stop(process)

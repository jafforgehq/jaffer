import os from 'node:os';

/** The CPU and memory strip of the title bar (Settings → Appearance → System stats, off by default). */

/** All cores' busy and total time so far: CPU use is the busy share of the time between two samples. */
function cpuTimes(): { busy: number; total: number } {
  let busy = 0;
  let total = 0;
  for (const { times: t } of os.cpus()) {
    busy += t.user + t.nice + t.sys + t.irq;
    total += t.user + t.nice + t.sys + t.irq + t.idle;
  }
  return { busy, total };
}
/** `wanted`: the setting is on and the window exists. Returns the function that starts or stops the sampling to match. */
export function systemStats(wanted: () => boolean, send: (stats: { cpu: number; mem: number }) => void): () => void {
  let statsTimer: NodeJS.Timeout | null = null;
  let lastCpu = cpuTimes();
  /** Sends CPU and memory in use every 5 s, only while the setting is on and the window exists. */
  function sync(): void {
    const on = wanted();
    if (on && !statsTimer) {
      lastCpu = cpuTimes();
      statsTimer = setInterval(() => {
        if (!wanted()) return sync();
        const now = cpuTimes();
        const total = now.total - lastCpu.total;
        const cpu = total > 0 ? Math.min(1, Math.max(0, (now.busy - lastCpu.busy) / total)) : 0;
        lastCpu = now;
        send({ cpu, mem: Math.min(1, Math.max(0, 1 - os.freemem() / os.totalmem())) });
      }, 5000);
    } else if (!on && statsTimer) {
      clearInterval(statsTimer);
      statsTimer = null;
    }
  }
  return sync;
}

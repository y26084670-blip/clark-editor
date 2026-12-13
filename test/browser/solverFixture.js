// Only create placeholder files in the browser's isolated test filesystem.
export const solverFiles = {
  "version.json": JSON.stringify({ schemaVersion: 1, product: "clark.app", version: "2.01.06" }),
  "config/runtime.json": JSON.stringify({ schemaVersion: 2, mpiRanks: 4, mpiexec: "mpi\\bin\\mpiexec.exe" }),
  "commands/Invoke-ClarkProtocol.ps1": "fixture",
  "runtime/bin/clark3XX32.exe": "fixture",
  "runtime/bin/clark3XX64.exe": "fixture",
};

export async function createSolverFixture(disk) {
  const app = await disk.getDirectoryHandle("clark.app", { create: true });
  for (const [path, content] of Object.entries(solverFiles)) {
    const parts = path.split("/");
    const name = parts.pop();
    let dir = app;
    for (const part of parts) dir = await dir.getDirectoryHandle(part, { create: true });
    const file = await dir.getFileHandle(name, { create: true });
    const stream = await file.createWritable();
    await stream.write(content);
    await stream.close();
  }
}

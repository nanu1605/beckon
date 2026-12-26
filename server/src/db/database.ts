import pg from "pg";

export type Database = pg.Pool;
export type Client = pg.PoolClient;

export const openDatabase = (connectionString: string, onLost: (error: Error) => void): Database => {
  const pool = new pg.Pool({
    connectionString,
    max: 10,
    connectionTimeoutMillis: 3_000, // without it, a request would wait for a free connection for ever
    idleTimeoutMillis: 30_000,
    maxLifetimeSeconds: 1_800,
    statement_timeout: 10_000,
    lock_timeout: 5_000,
    idle_in_transaction_session_timeout: 10_000,
    query_timeout: 12_000,
    keepAlive: true,
    application_name: "beckon-server",
  });
  pool.on("error", onLost); // without it, a lost connection that nobody uses would end the program
  pool.on("connect", (client) => { client.on("error", () => undefined); }); // and the same for one that a transaction has taken
  return pool;
};

/**
 * Runs the work in one transaction. Whatever must stay, even if the caller is refused, has to be returned from the work and
 * not thrown inside it, because an error undoes everything.
 */
export const inTransaction = async <T>(database: Database, work: (client: Client) => Promise<T>): Promise<T> => {
  const client = await database.connect();
  let broken: Error | undefined;
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch((e: Error) => { broken = e; });
    throw error;
  } finally {
    client.release(broken); // a connection that cannot even undo is thrown away
  }
};

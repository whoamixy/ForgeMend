// Stand-ins for the preview and browser tests. They send and deploy nothing.
export const demoAdapters = (store) => ({
  demo: true, supportsCode: false,
  botStatus: async () => true,
  send: async () => {},
  createRelease: async () => ({ status: 'live' }),
  rollback: async () => {},
  restartWorker: async (id) => { await store.patch('workers', id, { alive: true, lastSeen: new Date().toISOString() }); },
});

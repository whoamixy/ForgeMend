const viewer = ['home.read', 'users.read', 'content.read', 'config.read', 'plans.read', 'payments.read', 'broadcast.read', 'releases.read', 'workers.read', 'settings.read'];
const support = [...viewer, 'users.write', 'logs.read'];
const admin = [...support, 'content.write', 'config.write', 'plans.write', 'broadcast.write', 'releases.write', 'workers.write', 'settings.write'];
const owner = [...admin, 'admins.read', 'admins.write'];
export const ROLES = { Owner: owner, Admin: admin, Support: support, Viewer: viewer };
export const can = (role, permission) => Boolean(ROLES[role]?.includes(permission));

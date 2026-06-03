// GET /version — returns the latest published connector binary version.
// The connector polls this on startup and periodically to check for updates.
export default async function versionRoutes(fastify) {
  fastify.get('/version', async () => ({
    connector: process.env.CONNECTOR_VERSION || '0.1.0',
    // Download URLs keyed by platform/arch — served from object storage or GitHub Releases
    downloads: {
      'linux-arm64': process.env.DOWNLOAD_LINUX_ARM64 || '',
      'linux-arm':   process.env.DOWNLOAD_LINUX_ARM   || '',
      'windows-amd64': process.env.DOWNLOAD_WINDOWS_AMD64 || '',
    },
  }));
}

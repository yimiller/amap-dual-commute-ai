const { URL } = require('url');
const { handleApiRequest } = require('../lib/handler');

module.exports = async (req, res) => {
  const parsedUrl = new URL(req.url, `https://${req.headers.host || 'localhost'}`);
  return handleApiRequest(req, res, parsedUrl);
};

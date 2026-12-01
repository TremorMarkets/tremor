// The server's clock, so a device with a wrong clock still shows the right minute.
module.exports = (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({ now: Date.now() });
};

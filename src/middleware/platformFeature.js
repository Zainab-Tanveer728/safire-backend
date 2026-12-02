const PlatformSettings = require('../models/PlatformSettings');

function requirePlatformFeature(feature) {
  return async (req, res, next) => {
    try {
      const settings = await PlatformSettings.findOne({ key: 'global' }).select('maintenanceMode featureFlags').lean();
      if (settings?.maintenanceMode && req.user?.role !== 'admin') {
        return res.status(503).json({ message: 'Safire is temporarily under maintenance. Please try again later.' });
      }
      if (settings?.featureFlags?.[feature] === false && req.user?.role !== 'admin') {
        return res.status(503).json({ message: 'This feature is temporarily unavailable.' });
      }
      return next();
    } catch (error) {
      console.error(`[Platform feature gate: ${feature}]`, error.message);
      return res.status(503).json({ message: 'Platform access settings could not be verified.' });
    }
  };
}

module.exports = { requirePlatformFeature };

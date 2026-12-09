// // const jwt  = require('jsonwebtoken');
// // const User = require('../models/User');

// // const protect = async (req, res, next) => {
// //   try {
// //     // Accept token from Authorization header OR query param
// //     // (query param needed for browser redirects like GitHub OAuth)
// //     const authHeader = req.headers.authorization;
// //     const token =
// //       (authHeader?.startsWith('Bearer ') ? authHeader.split(' ')[1] : null)
// //       || req.query.token
// //       || null;

// //     if (!token) {
// //       return res.status(401).json({ message: 'No token provided. Please log in.' });
// //     }

// //     const decoded = jwt.verify(token, process.env.JWT_SECRET);
// //     const user    = await User.findById(decoded.userId).select('-password');

// //     if (!user) {
// //       return res.status(401).json({ message: 'User no longer exists.' });
// //     }

// //     if (user.isSuspended) {
// //       return res.status(403).json({ message: 'Account suspended.' });
// //     }

// //     req.user = user; // available as req.user in all protected routes
// //     next();
// //   } catch (err) {
// //     return res.status(401).json({ message: 'Invalid or expired token.' });
// //   }
// // };

// // // Role guard — use after protect
// // // Usage: router.get('/admin', protect, restrictTo('admin'), handler)
// // const restrictTo = (...roles) => (req, res, next) => {
// //   if (!roles.includes(req.user.role)) {
// //     return res.status(403).json({ message: 'You do not have permission to do this.' });
// //   }
// //   next();
// // };

// // // module.exports = { protect, restrictTo };


// const jwt  = require('jsonwebtoken');
// const User = require('../models/User');

// const protect = async (req, res, next) => {
//   try {
//     const authHeader = req.headers.authorization;
//     // B3: query-string token only allowed on the GitHub connect redirect
//     const allowQuery = req.originalUrl.split('?')[0].endsWith('/github/connect');

//     const token =
//       (authHeader?.startsWith('Bearer ') ? authHeader.split(' ')[1] : null)
//       || (allowQuery ? req.query.token : null)
//       || null;

//     if (!token) {
//       return res.status(401).json({ message: 'No token provided. Please log in.' });
//     }

//     const decoded = jwt.verify(token, process.env.JWT_SECRET);

//     // B2: reset / github-state tokens can't be used as login tokens
//     if (decoded.purpose) {
//       return res.status(401).json({ message: 'Invalid token.' });
//     }

//     const user = await User.findById(decoded.userId).select('-password');
//     if (!user) {
//       return res.status(401).json({ message: 'User no longer exists.' });
//     }

//     // B4: check both the old flag and the new status field
//     if (user.isSuspended || user.status === 'suspended' || user.status === 'removed') {
//       return res.status(403).json({ message: 'Account suspended.' });
//     }

//     req.user = user;
//     next();
//   } catch (err) {
//     return res.status(401).json({ message: 'Invalid or expired token.' });
//   }
// };

// const restrictTo = (...roles) => (req, res, next) => {
//   if (!roles.includes(req.user.role)) {
//     return res.status(403).json({ message: 'You do not have permission to do this.' });
//   }
//   next();
// };

// module.exports = { protect, restrictTo };
  

const jwt  = require('jsonwebtoken');
const User = require('../models/User');
const { clearExpiredSuspension } = require('../services/contentModerationService');

function suspensionDetails(user) {
  const endsAt = user.suspendedUntil ? new Date(user.suspendedUntil).toISOString() : null;
  const moderationSuspension = user.suspensionSource === 'moderation';
  return {
    message: endsAt ? `Account suspended until ${endsAt}.` : 'Account suspended. Contact support.',
    code: moderationSuspension ? 'MODERATION_SUSPENDED' : 'ADMIN_ACCOUNT_SUSPENDED',
    suspension: {
      source: moderationSuspension ? 'moderation' : 'admin',
      endsAt,
      temporary: Boolean(endsAt),
    },
  };
}

function createProtect({ allowSuspended = false } = {}) {
  return async (req, res, next) => {
    try {
      const authHeader = req.headers.authorization;
      const allowQuery = req.originalUrl.split('?')[0].endsWith('/github/connect');
      const token =
        (authHeader?.startsWith('Bearer ') ? authHeader.split(' ')[1] : null)
        || (allowQuery ? req.query.token : null)
        || null;

      if (!token) {
        return res.status(401).json({ message: 'No token provided. Please log in.' });
      }

      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      if (decoded.purpose) {
        return res.status(401).json({ message: 'Invalid token.' });
      }

      let user = await User.findById(decoded.userId).select('-password');
      if (!user) {
        return res.status(401).json({ message: 'User no longer exists.' });
      }

      user = await clearExpiredSuspension(user);
      if (user.status === 'removed') {
        return res.status(403).json({
          code: 'ACCOUNT_REMOVED',
          message: 'Your account has been removed by an administrator. Contact support if you need help.',
          accountStatus: 'removed',
        });
      }
      if ((user.isSuspended || user.status === 'suspended') && !allowSuspended) {
        return res.status(403).json(suspensionDetails(user));
      }

      req.user = user;
      return next();
    } catch (err) {
      return res.status(401).json({ message: 'Invalid or expired token.' });
    }
  };
}

const protect = createProtect();
const protectForModerationAppeal = createProtect({ allowSuspended: true });

// Role guard - use after protect
// Usage: router.get('/admin', protect, restrictTo('admin'), handler)
const restrictTo = (...roles) => (req, res, next) => {
  if (!roles.includes(req.user.role)) {
    return res.status(403).json({ message: 'You do not have permission to do this.' });
  }
  next();
};

module.exports = { protect, protectForModerationAppeal, restrictTo };
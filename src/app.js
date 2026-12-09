require('dotenv').config();
const express   = require('express');
const cors      = require('cors');
const session   = require('express-session');
const passport  = require('../passport');
const rateLimit = require('express-rate-limit');
const path      = require('path');
const fs        = require('fs');   // <-- MODULE 2 (wapas joda)
const http = require('http');
const { attachMeetingSignaling } = require('./socket/meetingSignaling'); 
const { startAdminDashboardChangeStream } = require('./socket/adminDashboardEvents');
const connectDB = require('./config/db');

// ── Passport ───────────────────────────────────────────────────────────────
require('../passport');

const app = express();

// Render ke proxy ke peeche chalne ke liye (rate limit + secure cookie ke liye zaroori)
app.set('trust proxy', 1);

// <-- MODULE 2 (wapas joda): multer folder khud nahi banata, isliye yahan banate hain
['uploads', path.join('uploads', 'resumes')].forEach((dir) => {
  fs.mkdirSync(path.join(process.cwd(), dir), { recursive: true });
});

// ── CORS — must be first, before everything else ───────────────────────────
const corsOptions = {
  origin:         (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/$/, ''),
  credentials:    true,
  methods:        ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
};
app.use(cors(corsOptions));
app.options(/.*/, cors(corsOptions)); 

app.use(express.json());

// ── Session (single registration) ─────────────────────────────────────────
app.use(session({
  secret:            process.env.JWT_SECRET,
  resave:            false,
  saveUninitialized: false,
  cookie: {
    secure:   process.env.NODE_ENV === 'production',   // true on Render (HTTPS)
    httpOnly: true,
    maxAge:   10 * 60 * 1000, // 10 min — enough for OAuth flow
    sameSite: 'lax',
  },
}));

// ── Passport ───────────────────────────────────────────────────────────────
app.use(passport.initialize());
app.use(passport.session());

// ── Rate limiting ──────────────────────────────────────────────────────────
app.use('/api/', rateLimit({
  windowMs: 15 * 60 * 1000,
  max:      process.env.NODE_ENV === 'production' ? 1500 : 5000,   // 100 was too low: pages poll, and examiners share one IP
  message:  { message: 'Too many requests. Please slow down.' },
  skip:     (req) => req.originalUrl.startsWith('/api/meetings')
                  || req.originalUrl.startsWith('/api/notifications'),
}));

// ── Routes ─────────────────────────────────────────────────────────────────
app.use('/api/auth',    require('./routes/authRoutes'));
app.use('/api/client', require('./routes/clientRoutes'));
app.use('/api/profile', require('./routes/profileRoutes'));
app.use('/api/ai',      require('./routes/aiRoutes'));
app.use('/api/admin',   require('./routes/adminRoutes'));
app.use('/api/moderation', require('./routes/contentModerationRoutes'));
app.use('/api/freelancer', require('./routes/freelancerRoutes')); 
app.use('/api/proposals',  require('./routes/proposalRoutes'));   // <-- MODULE 2 (wapas joda)
app.use('/uploads',     express.static(path.join(__dirname, 'uploads')));
app.use('/api', require('./routes/reviewRoutes'));
app.use('/api/projects', require('./routes/projectRoutes'));
app.use('/api/notifications', require('./routes/notificationRoutes'));
app.use('/api/meetings',     require('./routes/meetingRoutes'));
app.use('/api/requirements', require('./routes/requirementRoutes')); 
app.use('/api/jobs',        require('./routes/jobRoutes'));
app.use('/api/freelancers', require('./routes/freelancerDirectoryRoutes'));
// with your other app.use(...) route lines:
app.use('/uploads/avatars', express.static(path.join(__dirname, '../uploads/avatars')));
app.use('/uploads/logos',   express.static(path.join(__dirname, '../uploads/logos')));
app.use('/api/change-requests', require('./routes/changeRequestRoutes'));
app.use('/api/disputes',        require('./routes/disputeRoutes'));
app.use('/api/admin/scam', require('./routes/scamRoutes'));
app.use('/api/admin/fake-profiles', require('./routes/fakeProfileRoutes'));   // Module 4 FE-3 (M29)
app.use('/api/admin/trust',         require('./routes/trustScoreRoutes'));    // Module 4 FE-4 (M30)
// after the database is connected / the server starts listening:
require('./services/changeRequestScheduler').start();

app.use((error, req, res, next) => {
  if (error?.type === 'entity.too.large') {
    return res.status(413).json({
      message: 'This request is too large. Shorten each user-written text field to 20,000 characters or fewer.',
    });
  }
  return next(error);
});

app.get('/', (req, res) => res.send('API is running.'));

// ── Start ──────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 5000;
const server = http.createServer(app);
app.set('io', attachMeetingSignaling(server));      // live call messages + "meeting ended" push

async function startServer() {
  await connectDB();
  startAdminDashboardChangeStream(app.get('io'));
  require('./services/changeRequestScheduler').start();
  server.listen(PORT, () => {
    console.log(`Server ready on port ${PORT}`);
  });
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error(`[Startup] MongoDB connection failed; server was not started: ${error.message}`);
    process.exit(1);
  });
}

module.exports = { app, server, startServer };

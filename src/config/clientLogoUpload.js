const multer = require("multer");
const path = require("path");
const fs = require("fs");

const logoDir = path.join(__dirname, "../../uploads/logos");
fs.mkdirSync(logoDir, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, callback) => callback(null, logoDir),
    filename: (req, file, callback) => {
      const extension = path.extname(file.originalname).toLowerCase();
      callback(null, `logo_${req.user._id}_${Date.now()}${extension}`);
    },
  }),
  fileFilter: (_req, file, callback) => {
    const allowedTypes = ["image/svg+xml", "image/png", "image/jpeg"];
    if (allowedTypes.includes(file.mimetype)) return callback(null, true);
    return callback(new Error("Only SVG, PNG, and JPG logos are accepted."));
  },
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
}).single("logo");

module.exports = (req, res, next) => {
  upload(req, res, (error) => {
    if (!error) return next();
    if (error.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({ message: "Logo must be 2 MB or smaller." });
    }
    return res.status(400).json({ message: error.message || "Logo upload failed." });
  });
};

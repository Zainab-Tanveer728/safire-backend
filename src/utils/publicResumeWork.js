const TARGET_SECTIONS = [
  {
    title: 'Projects from resume',
    matches: (heading) => /^(?:(?:selected|personal|academic|side|key)\s+)?projects?$/.test(heading),
  },
  {
    title: 'Experience from resume',
    matches: (heading) => /^(?:(?:professional|work|relevant|employment)\s+)?experience(?:\s+history)?$|^employment(?:\s+history)?$|^work\s+history$|^internships?$/.test(heading),
  },
];

const SECTION_HEADING = /^(?:(?:selected|personal|academic|side|key)\s+)?projects?$|^(?:(?:professional|work|relevant|employment)\s+)?experience(?:\s+history)?$|^employment(?:\s+history)?$|^work\s+history$|^internships?$|^(?:education|academic background|skills?|technical skills|certifications?|certificates?|summary|professional summary|profile|objective|awards?|achievements?|languages?|references?)$/i;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const CONTACT_LABEL = /\b(?:email|phone|mobile|address)\s*[:|]/i;
const MAX_SECTION_CHARS = 3000;

function normalizeHeading(line) {
  return line
    .replace(/^[#\s]+|[\s:#]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function isContactLine(line) {
  const digits = line.replace(/\D/g, '').length;
  return EMAIL.test(line)
    || CONTACT_LABEL.test(line)
    || (digits >= 10 && digits <= 15 && /^[+()\d\s.-]+$/.test(line));
}

function extractPublicResumeWork(resumeText) {
  if (typeof resumeText !== 'string' || !resumeText.trim()) return [];

  const sections = [];
  let activeSection = null;

  for (const rawLine of resumeText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      if (activeSection && activeSection.lines.length) activeSection.lines.push('');
      continue;
    }

    const heading = normalizeHeading(line);
    if (SECTION_HEADING.test(heading)) {
      const target = TARGET_SECTIONS.find((section) => section.matches(heading));
      activeSection = target ? { title: target.title, lines: [] } : null;
      if (activeSection) sections.push(activeSection);
      continue;
    }

    if (activeSection && !isContactLine(line)) {
      sections[sections.length - 1].lines.push(line);
    }
  }

  return sections
    .map(({ title, lines }) => ({
      title,
      description: lines.join('\n').trim().slice(0, MAX_SECTION_CHARS),
    }))
    .filter((section) => section.description);
}

module.exports = { extractPublicResumeWork };

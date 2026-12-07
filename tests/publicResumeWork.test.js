const test = require('node:test');
const assert = require('node:assert/strict');
const { extractPublicResumeWork } = require('../src/utils/publicResumeWork');

test('exposes resume project and experience sections without contact details or unrelated sections', () => {
  const work = extractPublicResumeWork(`Jane Doe
Email: jane@example.com

Projects
Shop Dashboard | React, Node.js
Built an inventory dashboard for a local retailer.

Experience
Frontend Developer, Acme
2023 - 2025
Created accessible customer-facing web features.
Phone: +1 (555) 123-4567

Education
BS Computer Science`);

  assert.deepEqual(work, [
    {
      title: 'Projects from resume',
      description: 'Shop Dashboard | React, Node.js\nBuilt an inventory dashboard for a local retailer.',
    },
    {
      title: 'Experience from resume',
      description: 'Frontend Developer, Acme\n2023 - 2025\nCreated accessible customer-facing web features.',
    },
  ]);
});

test('returns no public work for resumes without project or experience sections', () => {
  assert.deepEqual(extractPublicResumeWork('Skills\nReact\nEducation\nBS Computer Science'), []);
});

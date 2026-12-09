const SKILL_ALIASES = new Map([
  ['reactjs', 'react'],
  ['nodejs', 'node'],
  ['js', 'javascript'],
]);

function skillEntries(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') return value.split(',');
  if (value && typeof value === 'object') return [value];
  return [];
}

function skillName(value) {
  if (typeof value === 'string') return value.trim();
  if (!value || typeof value !== 'object') return '';
  const name = value.name ?? value.skill ?? value.label ?? value.value;
  return typeof name === 'string' ? name.trim() : '';
}

function canonicalSkill(value) {
  const normalized = skillName(value).toLowerCase().replace(/[^a-z0-9]/g, '');
  return SKILL_ALIASES.get(normalized) || normalized;
}

function matchJobSkills(jobSkills, freelancerSkills) {
  const freelancerSkillSet = new Set(
    skillEntries(freelancerSkills).map(canonicalSkill).filter(Boolean),
  );
  const requiredSkills = [];
  const seenRequired = new Set();

  for (const skill of skillEntries(jobSkills)) {
    const name = skillName(skill);
    const canonical = canonicalSkill(skill);
    if (!name || !canonical || seenRequired.has(canonical)) continue;
    seenRequired.add(canonical);
    requiredSkills.push({ name, canonical });
  }

  const matchedSkills = requiredSkills
    .filter(({ canonical }) => freelancerSkillSet.has(canonical))
    .map(({ name }) => name);

  return {
    skillMatchCount: matchedSkills.length,
    matchedSkills,
    skillRequiredCount: requiredSkills.length,
    coverage: requiredSkills.length ? matchedSkills.length / requiredSkills.length : 0,
  };
}

module.exports = { skillEntries, skillName, canonicalSkill, matchJobSkills };

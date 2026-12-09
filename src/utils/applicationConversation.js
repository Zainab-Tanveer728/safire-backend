const LIVE_APPLICATION_STATUSES = new Set(['pending', 'shortlisted', 'offered']);
const SHORTLISTED_SYSTEM_MESSAGE = 'You have been shortlisted for this job. You can chat here about scope, price and timing.';
const PROJECT_STARTED_SYSTEM_MESSAGE = 'Project started';

const idOf = (value) => String(value?._id || value || '');

function getConversationState({ application, job, project }) {
  if (application.status === 'accepted') {
    if (!project || idOf(project.freelancer) !== idOf(application.freelancer)
      || (project.job && idOf(project.job) !== idOf(job._id))
      || job.status !== 'in_progress'
      || (job.hiredFreelancer && idOf(job.hiredFreelancer) !== idOf(application.freelancer))) {
      return {
        type: 'project',
        label: 'Project conversation',
        readOnly: true,
        readOnlyReason: 'The project is unavailable. This conversation is read-only.',
      };
    }

    if (project.status === 'completed') {
      return { type: 'project', label: 'Project conversation', readOnly: true, readOnlyReason: 'The project is completed. This conversation is read-only.' };
    }
    if (project.status === 'cancelled') {
      return { type: 'project', label: 'Project conversation', readOnly: true, readOnlyReason: 'The project was cancelled. This conversation is read-only.' };
    }
    if (project.status === 'terminated') {
      return { type: 'project', label: 'Project conversation', readOnly: true, readOnlyReason: 'The project was ended by an administrator. This conversation is read-only.' };
    }
    if (['active', 'paused', 'disputed'].includes(project.status)) {
      return { type: 'project', label: 'Project conversation', readOnly: false, readOnlyReason: null, projectId: project._id };
    }
    return { type: 'project', label: 'Project conversation', readOnly: true, readOnlyReason: 'The project is no longer active. This conversation is read-only.' };
  }

  if (job.status === 'closed') {
    return { type: 'proposal', label: 'Proposal conversation', readOnly: true, readOnlyReason: 'This job was closed without a hire. The conversation is read-only.' };
  }
  if (job.status === 'in_progress') {
    return { type: 'proposal', label: 'Proposal conversation', readOnly: true, readOnlyReason: 'This applicant was not selected. The conversation is read-only.' };
  }
  if (application.status === 'invited') {
    return { type: 'proposal', label: 'Proposal conversation', readOnly: true, readOnlyReason: 'You can chat after the freelancer submits a proposal.' };
  }
  if (LIVE_APPLICATION_STATUSES.has(application.status) && job.status === 'open') {
    return { type: 'proposal', label: 'Proposal conversation', readOnly: false, readOnlyReason: null };
  }
  return { type: 'proposal', label: 'Proposal conversation', readOnly: true, readOnlyReason: 'This application is no longer active. The conversation is read-only.' };
}

function messagesForProjectStart(messages = []) {
  const projectMessages = messages
    .filter((message) => !(message.system && message.text === SHORTLISTED_SYSTEM_MESSAGE));
  if (!projectMessages.some((message) => message.system && message.text === PROJECT_STARTED_SYSTEM_MESSAGE)) {
    projectMessages.push({ system: true, text: PROJECT_STARTED_SYSTEM_MESSAGE, createdAt: new Date() });
  }
  return projectMessages;
}

module.exports = {
  getConversationState,
  messagesForProjectStart,
  SHORTLISTED_SYSTEM_MESSAGE,
  PROJECT_STARTED_SYSTEM_MESSAGE,
};

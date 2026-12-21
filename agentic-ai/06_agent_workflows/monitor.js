'use strict';

const fs = require('node:fs');
const path = require('node:path');

const TASKS_FILE = path.resolve(__dirname, 'tasks.json');
const CHECK_INTERVAL_MS = 5000;

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateTasks(tasks) {
  if (!Array.isArray(tasks)) {
    throw new Error('invalid task data: expected tasks.json to contain a JSON array');
  }

  tasks.forEach((task, index) => {
    if (!isObject(task)) {
      throw new Error(`invalid task data: task at index ${index} must be an object`);
    }

    if (
      !Object.prototype.hasOwnProperty.call(task, 'id') ||
      (typeof task.id !== 'string' && typeof task.id !== 'number')
    ) {
      throw new Error(`invalid task data: task at index ${index} must have a string or number id`);
    }

    if (typeof task.action !== 'string' || task.action.trim() === '') {
      throw new Error(`invalid task data: task at index ${index} must have a non-empty string action`);
    }

    if (typeof task.status !== 'string' || task.status.trim() === '') {
      throw new Error(`invalid task data: task at index ${index} must have a non-empty string status`);
    }
  });

  return tasks;
}

function checkTasks() {
  let fileContents;

  try {
    fileContents = fs.readFileSync(TASKS_FILE, 'utf8');
  } catch (error) {
    const reason = error && error.message ? error.message : String(error);
    console.error(`Error reading tasks.json: ${reason}`);
    return;
  }

  let tasks;
  try {
    tasks = validateTasks(JSON.parse(fileContents));
  } catch (error) {
    const reason = error instanceof SyntaxError
      ? `invalid JSON: ${error.message}`
      : error.message;
    console.error(`Error: invalid task data (${reason})`);
    return;
  }

  const pendingTask = tasks.find((task) => task.status === 'pending');
  if (pendingTask) {
    console.log(pendingTask.action);
  } else {
    console.log('no pending tasks');
  }
}

checkTasks();
setInterval(checkTasks, CHECK_INTERVAL_MS);

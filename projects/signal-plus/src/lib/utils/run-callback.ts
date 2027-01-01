export function runCallback(name: string, callback: () => void): void {
  try {
    callback();
  } catch (error) {
    console.error(`Error in ${name} callback:`, error);
  }
}

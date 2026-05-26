import React from 'react';

type StepCardDisplayInfoProps = {
  normalizedTitle: string;
  normalizedDescription: string;
};

export function StepCardDisplayInfo({ normalizedTitle, normalizedDescription }: StepCardDisplayInfoProps): React.ReactElement {
  return (
    <div className="mt-3 p-3 bg-gray-50 dark:bg-gray-700 rounded-md">
      <h4 className="text-md font-semibold text-gray-800 dark:text-gray-200">{normalizedTitle}</h4>
      <p className="text-sm text-gray-600 dark:text-gray-400">{normalizedDescription}</p>
    </div>
  );
}

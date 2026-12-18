import { RequireAuth } from '../../src/components/RequireAuth';
import { ReadingHome } from '../../src/features/reading/ReadingHome';

export default function ReadingRoute() {
  return (
    <RequireAuth>
      <ReadingHome />
    </RequireAuth>
  );
}

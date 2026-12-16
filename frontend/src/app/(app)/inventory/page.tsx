import { Suspense } from 'react';
import { InventoryPage } from '../../../routes/InventoryPage';

export default function InventoryRoute() {
  return (
    <Suspense fallback={null}>
      <InventoryPage />
    </Suspense>
  );
}

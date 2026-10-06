import { Route, Routes } from 'react-router';
import { NotFoundContent } from '../../app';
import { CategoriesPage } from './CategoriesPage';
import { ChunksPage } from './ChunksPage';
import { CmsLayout } from './CmsLayout';
import { DocumentPage } from './DocumentPage';
import { JobsPage } from './JobsPage';
import { LibraryPage } from './LibraryPage';
import { PoliciesPage } from './PoliciesPage';
import { ReviewPage } from './ReviewPage';
import { SearchPage } from './SearchPage';

/**
 * Everything under /cms/* (inside <StaffShell>, guarded by knowledge:read). Nested routes are relative and
 * share CmsLayout (live "cms" events + the section navigation):
 *   /cms                       document library
 *   /cms/d/:documentId         one document: versions, review/publish actions, processing history
 *   /cms/v/:versionId/chunks   how a version was cut for retrieval
 *   /cms/review                versions waiting for review / approved but not published
 *   /cms/jobs                  processing jobs (uploads and re-indexes)
 *   /cms/search                retrieval test console
 *   /cms/policies              policy engine rule sets
 *   /cms/categories            knowledge categories
 */
export function CmsRoutes() {
  return (
    <Routes>
      <Route element={<CmsLayout />}>
        <Route index element={<LibraryPage />} />
        <Route path="d/:documentId" element={<DocumentPage />} />
        <Route path="v/:versionId/chunks" element={<ChunksPage />} />
        <Route path="review" element={<ReviewPage />} />
        <Route path="jobs" element={<JobsPage />} />
        <Route path="search" element={<SearchPage />} />
        <Route path="policies" element={<PoliciesPage />} />
        <Route path="categories" element={<CategoriesPage />} />
        <Route path="*" element={<NotFoundContent />} />
      </Route>
    </Routes>
  );
}

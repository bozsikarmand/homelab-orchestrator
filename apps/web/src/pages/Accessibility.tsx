import LegalDocumentPage from '../components/LegalDocumentPage';

export default function Accessibility() {
  return (
    <LegalDocumentPage
      endpoint="/legal/accessibility"
      title="Accessibility Statement"
      backTo="/login"
      backLabel="Back to login"
    />
  );
}

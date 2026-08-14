import LegalDocumentPage from '../components/LegalDocumentPage';

export default function Terms() {
  return (
    <LegalDocumentPage
      endpoint="/legal/terms"
      title="Terms of Service"
      backTo="/login"
      backLabel="Back to login"
    />
  );
}

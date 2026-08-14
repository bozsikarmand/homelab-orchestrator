import LegalDocumentPage from '../components/LegalDocumentPage';

export default function Privacy() {
  return (
    <LegalDocumentPage
      endpoint="/legal/privacy"
      title="Privacy Policy"
      backTo="/login"
      backLabel="Back to login"
    />
  );
}

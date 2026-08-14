import LegalDocumentPage from '../components/LegalDocumentPage';

export default function Dpa() {
  return (
    <LegalDocumentPage
      endpoint="/legal/dpa"
      title="Data Processing Agreement"
      backTo="/login"
      backLabel="Back to login"
    />
  );
}

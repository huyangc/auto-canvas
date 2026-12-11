"""A review panel must belong to the requested case and audited request."""
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
from rsi_coupled_review import bound_record
from rsi_experiment import save,file_hash


class CoupledReviewTests(unittest.TestCase):
    def fixture(self,root):
        source=root/'input.cir';source.write_text('R1 a b 1k\n',encoding='utf8')
        protocol=dict(inputs={'A':dict(source=str(source),sha256=file_hash(source))})
        save(root/'protocol.json',protocol)
        output=root/'runs/layout-routing-new/A/attempt-01';output.mkdir(parents=True)
        native=output/'p.json';native.write_text('{}',encoding='utf8')
        svg=output/'p.svg';svg.write_text('<svg/>',encoding='utf8')
        record=dict(tag='A',label='layout-routing-new',source=str(source),source_sha256=file_hash(source),
                    output=str(output),code_files={'code.py':'hash'},placement=str(native),formal_svg=str(svg))
        path=output/'experiment-record.json';save(path,record)
        audit=dict(status='valid',record_sha256=file_hash(path),native_sha256=file_hash(native),formal_svg_sha256=file_hash(svg))
        save(output/'independent-audit.json',audit)
        save(root/'runs/layout-routing-new/request-plan.json',dict(cases=['A'],code_files=record['code_files'],protocol_sha256=file_hash(root/'protocol.json')))
        return protocol,path,record,audit

    def test_actual_bound_record_is_accepted(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);protocol,path,record,audit=self.fixture(root)
            self.assertEqual(bound_record(root,'layout-routing-new','A',protocol),(record,audit))

    def test_stale_audit_or_foreign_case_cannot_be_relabelled_as_success(self):
        for key,value in (('tag','B'),('label','layout-routing-old'),('code_files',{}),('source_sha256','wrong')):
            with self.subTest(key=key),tempfile.TemporaryDirectory() as directory:
                root=Path(directory);protocol,path,record,audit=self.fixture(root)
                record[key]=value;save(path,record)
                audit['record_sha256']=file_hash(path);save(path.with_name('independent-audit.json'),audit)
                with self.assertRaises(ValueError):bound_record(root,'layout-routing-new','A',protocol)

    def test_same_bytes_in_another_request_are_not_the_actual_drawing(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);protocol,path,record,audit=self.fixture(root)
            other=root/'historical.svg';other.write_bytes(Path(record['formal_svg']).read_bytes())
            record['formal_svg']=str(other);save(path,record)
            audit['record_sha256']=file_hash(path);save(path.with_name('independent-audit.json'),audit)
            with self.assertRaises(ValueError):bound_record(root,'layout-routing-new','A',protocol)


if __name__=='__main__':unittest.main()
